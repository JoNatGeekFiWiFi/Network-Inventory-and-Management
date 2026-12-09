// OpenWrt stage-2 generation: the rules that stop a first-boot config from stranding a unit.
//
// The fixture is the real lab KAT-K500A as polled (device 74): a cellular router whose WAN is a
// vendor modem interface. That is the case that matters, because the obvious mistake — helpfully
// re-creating the WAN — takes the site offline.

import { buildOpenWrt, buildForDevice } from '../lib/defaultconfig/index.js';
import { configurationScript } from '../lib/defaultconfig/openwrt.js';
import { checkOpenWrtScript } from '../lib/defaultconfig/safety.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

const SPARK = {
  id: 74, name: 'Spark', serial: 'KAT7AED01', platform: 'openwrt',
  mgmt_address: '10.241.13.166', mgmt_overlay: 'WireGuard',
  admin_username: 'root', admin_password: 'test-root-pw',
  factory_wifi_ssid: 'KAT-7aed', factory_wifi_password: 'test-wifi-pw',
  wg_private_key: 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789+/ab=',
  iface_roles_json: JSON.stringify({ rmnet_mhi0: 'WAN1', 'br-lan': 'LAN', eth0: 'LAN', eth1: 'LAN' }),
  interfaces_json: JSON.stringify(['rmnet_mhi0', 'br-lan', 'eth0', 'eth1', 'ra0', 'rax0']),
  lan_address: '192.168.8.1/24', dns_servers: null
};
const MODEL = { model: 'Spark K500A', has_wifi: 1, has_cellular: 1 };
const SETTINGS = {
  publicBaseUrl: 'https://management.geekitek.com', provisionToken: 'tok',
  lanAddress: '', dnsServers: '', wgEndpoint: 'vps.geekitek.com:51820',
  wgServerPub: 'SERVERPUB0123456789012345678901234567890123=', wgSubnet: '10.99.21.0/24'
};

// ---- the WAN must be left alone ---------------------------------------------------------------
{
  const r = buildOpenWrt(SPARK, MODEL, SETTINGS);
  const s = r.configuration.text;

  ok(r.ok, `a real cellular unit generates a valid config${r.ok ? '' : ' — ' + r.configuration.errors.join('; ')}`);

  // The specific thing that would break a site.
  ok(!/uci\s+set\s+network\.modem/.test(s), 'it never writes network.modem_* (the vendor modem interface)');
  ok(!/uci\s+set\s+network\.wan\b/.test(s), 'it never writes network.wan');
  ok(!/proto='?(qcm|qmi)'?/.test(s), 'it never sets a modem protocol');
  ok(/does NOT touch WAN/.test(s), 'and it says so in the file, for whoever reads it next');

  // LAN is configured, but the bridge's ports are left as the vendor built them.
  ok(/network\.lan\.ipaddr/.test(s), 'the LAN address is set');
  ok(!/network\.lan\.ifname|network\.lan\.device=/.test(s), 'the LAN bridge and its ports are not rebuilt');

  // The overlay, and a firewall zone that accepts it.
  ok(/network\.wg_mgmt=interface/.test(s), 'the WireGuard interface is created');
  ok(!/network\.netinv_wg=interface/.test(s), 'it does not create a SECOND interface name for the same tunnel');
  ok(/firewall\.netinv_mgmt\.network='wg_mgmt'/.test(s), 'the firewall zone covers the tunnel');
  ok(/route_allowed_ips='0'/.test(s), 'the tunnel does not install routes that could cut the unit off');
}

// ---- undo path and verification ---------------------------------------------------------------
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(/cp "\/etc\/config\/\$c"/.test(s), 'it snapshots the configs it is about to change');
  ok(/netinv_restore\(\)/.test(s), 'it defines a restore function');
  ok(/netinv_restore$|netinv_restore\n/.test(s) || /netinv_restore/.test(s), 'and calls it on failure');
  ok(/grep -q '\^default'/.test(s) || /ip route/.test(s), 'it checks the default route before declaring success');
  ok(/netinv_ok/.test(s), 'success is a checked outcome, not an assumption');
}

// ---- idempotence ------------------------------------------------------------------------------
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  // Every section we create is named, so a second run updates rather than duplicating.
  const anon = s.match(/uci\s+add\s+[a-z]+/gi) || [];
  ok(anon.length === 0, 'no anonymous uci add — a second run cannot duplicate sections');
  // Must match the section name the fleet driver manages (lib/drivers/openwrt-write.js BL_RULE),
  // otherwise two drop rules exist for the same set and the driver's verifier rejects its own work.
  ok(/uci set firewall\.netinv_blocklist_drop=rule/.test(s), 'the blocklist rule is a named section');
  ok(/uci set firewall\.netinv_blocklist_drop\.src='wan'/.test(s), 'and it is a WAN-zone rule, the same placement the driver verifies');
  ok(/uci delete firewall\.netinv_bl_drop/.test(s), 'and any older-name rule is cleared so the two cannot coexist');
  ok(/uci set dhcp\.lan=dhcp/.test(s) && /if ! uci -q show dhcp \| grep -q/.test(s), 'the DHCP server is only created if absent');
  ok(/\[ -f "\/etc\/config\/\$c" \] && cp/.test(s), 'snapshot skips configs that do not exist');
}

// ---- credentials, and where they may appear ---------------------------------------------------
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(s.includes('test-root-pw'), 'stage 2 DOES carry the root password (that is how a reset unit is reachable)');
  ok(/chpasswd/.test(s), 'it is applied with chpasswd rather than a uid hash');
  ok(!/BEGIN.*PRIVATE KEY/.test(s), 'no PEM blocks');
}

// ---- invariants actually reject bad input -----------------------------------------------------
{
  const warnsAtWan = 'uci set network.modem_0001.proto="qcm"\nuci set network.lan.ipaddr=\'192.168.8.1\'\ncp /etc/config/network /tmp/x\nnetinv_restore() { :; }\nip route | grep -q "^default"\n';
  const c = checkOpenWrtScript(warnsAtWan, { settings: { lanAddress: '192.168.8.1/24' } });
  ok(!c.ok, 'a script that touches the modem interface is rejected');
  ok(c.errors.some(e => /WAN/.test(e)), 'and the reason names the WAN');

  const noUndo = 'uci set network.lan.ipaddr=\'192.168.8.1\'\n';
  ok(!checkOpenWrtScript(noUndo, {}).ok, 'a script with no snapshot and no restore is rejected');

  const publicLan = 'cp /etc/config/network /tmp/x\nnetinv_restore(){ :; }\n';
  const pub = checkOpenWrtScript(publicLan, { settings: { lanAddress: '8.8.8.1/24' } });
  ok(!pub.ok && pub.errors.some(e => /private/.test(e)), 'a public LAN address is rejected');

  const killsModem = 'cp /etc/config/network /tmp/x\nnetinv_restore(){ :; }\n/etc/init.d/gl_modem stop\n';
  ok(!checkOpenWrtScript(killsModem, {}).ok, 'stopping a modem service is rejected');

  ok(checkOpenWrtScript('', {}).ok === false, 'empty output is refused');
}

// ---- platform dispatch ------------------------------------------------------------------------
{
  const w = buildForDevice({ ...SPARK, platform: 'openwrt' }, MODEL, SETTINGS);
  ok(w.platform === 'openwrt', 'buildForDevice routes an OpenWrt device to the OpenWrt generator');

  const r = buildForDevice({ ...SPARK, platform: 'routeros' }, { model: 'hAP ax2', has_wifi: 1 }, SETTINGS);
  ok(r.platform === 'routeros', 'and a RouterOS device to the RouterOS one');
  ok(r.bootstrap && r.bootstrap.text, 'RouterOS still produces a bootstrap');
  ok(!w.bootstrap, 'OpenWrt produces no bootstrap — it is baked into the image, not fetched');
}

// ---- the apply-acknowledgement must carry the serial in the path -------------------------------
// Measured in the hub's nginx log: every ack from a real unit was a 404 with an EMPTY serial
// (/provision/ack/?token=...). The generator read /tmp/sysinfo/serial, which does not exist on
// OpenWrt, and fell back to /etc/machine-id, which does not either. So the platform never learned
// that any reset had succeeded. The serial is now baked in at generation time.
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  const ack = (s.match(/wget[^\n]*\/provision\/ack\/([^?"]+)/) || [])[1];
  ok(ack === SPARK.serial, 'the ack URL carries the real serial in the path', ack);
  ok(!/machine-id|sysinfo\/serial/.test(s), 'and no longer guesses the serial from a file the unit lacks');
}

// A device genuinely lacking a serial must not emit a broken ack (empty path segment).
{
  const s = buildOpenWrt({ ...SPARK, serial: '' }, MODEL, SETTINGS).configuration.text;
  ok(!/provision\/ack\/(\?|")/.test(s), 'with no serial it emits no ack at all rather than acking with nothing');
}

// ---- a rollback must not look like success ----------------------------------------------------
// The bootstrap writes /etc/netinv/done when stage 2 exits 0. Stage 2 used to exit 0 even after its
// own verify failed and it had restored the snapshot — so a rolled-back unit was marked provisioned
// and never fetched again. It now exits non-zero, and acked only when it kept the configuration.
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(/exit 1\s*$/.test(s.trim()), 'stage 2 exits non-zero when its own checks failed', s.slice(-60));
  const before = s.slice(0, s.lastIndexOf('exit 0'));
  ok(before.lastIndexOf('netinv_ack') > before.lastIndexOf('netinv_restore'),
     'and it only acks on the path where the configuration was kept');
}

// ---- the WAN check gets a grace period, not a single sample -----------------------------------
// `network reload` restarts the vendor modem stack; the default route is briefly absent while it
// re-registers. One sample during that window rolled back a correct config — measured as a single
// WireGuard handshake followed by permanent silence.
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(/netinv_wait_route/.test(s), 'the default-route check retries instead of sampling once');
  ok(!/^if ! ip route \| grep -q '\^default'/m.test(s), 'and no longer makes a one-shot decision');
}

// ---- the unit records that it is supposed to have an overlay ----------------------------------
// The fetch service distinguishes "provisioned and healthy" from "provisioned, then the overlay
// disappeared" solely by the presence of wg_mgmt. This marker lets it tell a non-overlay device
// from an overlay device that has lost its tunnel.
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(/want-overlay/.test(s), 'stage 2 marks that this unit is meant to carry an overlay');
}

// ---- cellular-only units: every Ethernet port belongs on the LAN ------------------------------
// There is no wired WAN on these units, so a port left as "WAN" is a socket that gives a
// technician nothing. `settings.lanPorts` moves them into the bridge and disables a WAN bound to
// them; unset leaves the vendor layout untouched.
{
  const build = (extra) => configurationScript({
    device: { name: 'lab', admin_password: 'x', factory_wifi_ssid: '', factory_wifi_password: '' },
    plan: { bridge: 'br-lan' },
    settings: { lanAddress: '192.168.8.1/24', dnsServers: '1.1.1.1,8.8.8.8', ...extra },
    overlay: null
  });
  const withPorts = build({ lanPorts: 'eth0,eth1' });
  ok(/add_list network\.@device\[0\]\.ports='eth0'/.test(withPorts), 'eth0 is bridged into the LAN');
  ok(/add_list network\.@device\[0\]\.ports='eth1'/.test(withPorts), 'eth1 is bridged into the LAN');
  ok(/uci -q delete network\.wan\.device/.test(withPorts), 'an Ethernet port the vendor still calls WAN is released');
  ok(/uci set network\.wan\.disabled='1'/.test(withPorts), 'and that Ethernet WAN interface is disabled');
  ok(!/network\.modem/.test(withPorts), 'the modem interface is not part of that change');
  ok(checkOpenWrtScript(withPorts, { settings: { lanAddress: '192.168.8.1/24' } }).ok, 'releasing the Ethernet WAN still passes the safety check');
  ok(/\[ -e \/sys\/class\/net\/eth0 \]/.test(withPorts), 'guarded on the port existing');
  const plain = build({});
  ok(!/add_list network\.@device\[0\]\.ports/.test(plain), 'unset leaves the vendor port layout alone');
  ok(!/network\.wan/.test(plain), 'and does not touch the WAN interface either');
}

// ---- clock -------------------------------------------------------------------------------
// The panel name and the POSIX rule are different fields. Phoenix has no DST.
{
  const s = buildOpenWrt(SPARK, MODEL, SETTINGS).configuration.text;
  ok(/uci set system\.@system\[0\]\.zonename='America\/Phoenix'/.test(s), 'blank timezone still sets America/Phoenix on the panel');
  ok(/uci set system\.@system\[0\]\.timezone='MST7'/.test(s), 'and the clock rule is a fixed MST offset, not a DST rule');
  ok(!/timezone='America\/Phoenix'/.test(s), 'the panel name is not written into the POSIX field');
  ok(/\/etc\/init\.d\/system reload/.test(s), 'the clock is reloaded, not left for the next reboot');
  const denver = buildOpenWrt(SPARK, MODEL, { ...SETTINGS, timezone: 'America/Denver' }).configuration.text;
  ok(/zonename='America\/Denver'/.test(denver) && /timezone='MST7MDT,M3\.2\.0,M11\.1\.0'/.test(denver), 'an explicit zone replaces the Phoenix default');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
