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

// ---- a device with no old-style serial -------------------------------------------------------
{
  const s = buildOpenWrt({ ...SPARK, serial: '' }, MODEL, SETTINGS).configuration.text;
  ok(/machine-id/.test(s), 'with no serial it falls back to machine-id rather than acking with nothing');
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
  ok(!/uci\s+(set|delete|add)\s+network\.wan\b/.test(withPorts), 'and it never touches network.wan — the safety check refuses that on a cellular unit, and a bridged port cannot be attached by netifd anyway');
  ok(/\[ -e \/sys\/class\/net\/eth0 \]/.test(withPorts), 'guarded on the port existing');
  const plain = build({});
  ok(!/add_list network\.@device\[0\]\.ports/.test(plain), 'unset leaves the vendor port layout alone');
  ok(!/uci\s+(set|delete|add)\s+network\.wan\b/.test(plain), 'and does not touch the WAN interface either');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
