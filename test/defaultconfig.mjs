// Default-config generation: the shape rules that keep a reset from stranding a router.
//
// These assert behaviour, not wording. A golden file would break on every cosmetic edit and pass
// on a real regression; these fail when the config stops being idempotent, stops containing a
// rescue path, or starts leaking a secret into ROM.

import { portPlan, wirelessStack } from '../lib/defaultconfig/ports.js';
import { checkBootstrap, checkConfiguration } from '../lib/defaultconfig/safety.js';
import { buildRouterOS, splitEndpoint, overlayFor, settingsFrom } from '../lib/defaultconfig/index.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- fixtures ------------------------------------------------------------------------------------
// A hAP ax2 as it looks once the platform has polled it: five ports, roles set, radios found.
const AX2 = {
  id: 5, name: 'Yard AP', serial: 'HEX12345678', mgmt_address: '10.30.4.10', mgmt_overlay: 'WireGuard',
  admin_username: 'admin', admin_password: 'test-admin-pw',
  tech_username: 'fieldtech', tech_password: 'test-tech-pw',
  factory_wifi_ssid: 'netinv-yard', factory_wifi_password: 'test-wifi-pw',
  wg_private_key: 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789+/ab=',
  iface_roles_json: JSON.stringify({ ether1: 'WAN1', ether2: 'LAN', ether3: 'LAN', ether4: 'LAN', ether5: 'LAN' }),
  interfaces_json: JSON.stringify(['ether1', 'ether2', 'ether3', 'ether4', 'ether5', 'wifi1', 'wifi2'])
};
const AX2_MODEL = { model: 'hAP ax2', has_wifi: 1 };
const SETTINGS = {
  publicBaseUrl: 'https://management.geekitek.com', provisionToken: 'testprovisiontoken',
  lanAddress: '192.168.88.1/24', dnsServers: '1.1.1.1,8.8.8.8',
  wgEndpoint: 'vps.geekitek.com:51820', wgServerPub: 'SERVERPUBKEY0123456789012345678901234567890=',
  wgSubnet: '10.99.21.0/24'
};

// ---- port planning ------------------------------------------------------------------------------
{
  const p = portPlan(AX2);
  ok(p.source === 'roles', 'port roles from the device are used when present');
  ok(p.wan.join() === 'ether1', 'ether1 is the WAN');
  ok(p.lan.join() === 'ether2,ether3,ether4,ether5', 'the remaining ports are LAN, in port order');
  ok(p.wan.length === 1, 'exactly one WAN');

  // No roles at all → the RouterOS convention, and an honest warning rather than silent guessing.
  const bare = portPlan({ interfaces_json: JSON.stringify(['ether1', 'ether2', 'ether3']) });
  ok(bare.wan.join() === 'ether1', 'without roles, ether1 is assumed WAN');
  ok(bare.lan.join() === 'ether2,ether3', 'without roles, the rest are assumed LAN');
  ok(bare.source === 'fallback' && bare.warnings.length > 0, 'the assumption is reported as a warning');

  // Port order must be numeric, not lexical: otherwise ether10 sorts before ether2 and the
  // bridge ends up with the wrong ports (a real bug in naive implementations).
  const many = portPlan({ interfaces_json: JSON.stringify(['ether10', 'ether2', 'ether1', 'ether3']) });
  ok(many.lan.join() === 'ether2,ether3,ether10', 'LAN ports are ordered numerically (ether2 before ether10)');

  // A device with nothing on record must not invent a layout.
  const none = portPlan({});
  ok(none.wan.length === 0 && none.lan.length === 0, 'a device with no interfaces yields no fabricated ports');
  ok(none.warnings.length > 0, 'an unplannable device warns instead of guessing');

  // An existing bridge is reused rather than a second one created.
  const withBridge = portPlan({
    iface_roles_json: JSON.stringify({ ether1: 'WAN1', 'bridge-lan': 'LAN', ether2: 'LAN' }),
    interfaces_json: JSON.stringify([{ name: 'bridge-lan', type: 'bridge' }, 'ether1', 'ether2'])
  });
  ok(withBridge.bridge === 'bridge-lan', 'an existing bridge is reused');
  ok(!withBridge.lan.includes('bridge-lan'), 'the bridge is not added to itself as a port');

  // OpenWrt names its LAN bridge `br-lan`, which does NOT start with "bridge". Matching only on
  // that prefix listed the bridge as a physical port and lost the reuse.
  const owrt = portPlan({
    iface_roles_json: JSON.stringify({ rmnet_mhi0: 'WAN1', 'br-lan': 'LAN', eth0: 'LAN' }),
    interfaces_json: JSON.stringify(['rmnet_mhi0', 'br-lan', 'eth0', 'ra0'])
  });
  ok(owrt.bridge === 'br-lan', 'OpenWrt\'s br-lan is recognised as the bridge');
  ok(!owrt.lan.includes('br-lan'), 'and is not listed as one of its own ports');
  ok(owrt.wan.join() === 'rmnet_mhi0', 'the cellular modem interface is the WAN');
  ok(!owrt.lan.includes('ra0'), 'a wifi interface is not treated as a LAN port');

  // MGMT is deliberately excluded: a management port must not be bridged into the customer LAN.
  const mgmt = portPlan({
    iface_roles_json: JSON.stringify({ ether1: 'WAN1', ether2: 'LAN', ether5: 'MGMT' }),
    interfaces_json: JSON.stringify(['ether1', 'ether2', 'ether5'])
  });
  ok(!mgmt.lan.includes('ether5') && !mgmt.wan.includes('ether5'), 'a port marked MGMT is left out of both sides');
}

// ---- wireless stack detection -------------------------------------------------------------------
{
  ok(wirelessStack({ model: 'hAP ax2', has_wifi: 1 }) === 'wifi', 'ax hardware uses the wifi menu');
  ok(wirelessStack({ model: 'hAP ax3', has_wifi: 1 }) === 'wifi', 'ax3 uses the wifi menu');
  ok(wirelessStack({ model: 'hAP ac lite', has_wifi: 1 }) === 'wireless', 'ac hardware uses the legacy wireless menu');
  ok(wirelessStack({ model: 'RB5009', has_wifi: 0 }) === null, 'a router with no radios has no wireless stack');
}

// ---- the bootstrap ------------------------------------------------------------------------------
{
  const r = buildRouterOS(AX2, AX2_MODEL, SETTINGS);
  const b = r.bootstrap.text;

  ok(r.ok, `the generated pair passes its own invariants${r.ok ? '' : ' — ' + [...r.bootstrap.errors, ...r.configuration.errors].join('; ')}`);
  ok(/custom-script|reset button/i.test(b), 'the bootstrap says what it is and why it survives a reset');

  // The single most important property: no credentials in the part that lives in ROM.
  for (const secret of ['test-admin-pw', 'test-tech-pw', 'test-wifi-pw', AX2.wg_private_key]) {
    ok(!b.includes(secret), `the bootstrap does not contain "${secret.slice(0, 12)}…"`);
  }

  // Idempotence: every add is guarded by a find.
  const adds = (b.match(/^\s*\/[a-z/-]+ .*\badd\b/gm) || []);
  const unguarded = adds.filter(l => !/find where/.test(l) && !/^\s*\/system (script|scheduler)/.test(l) && !/list member add/.test(l));
  ok(unguarded.length === 0, `every add in the bootstrap is guarded by a find${unguarded.length ? ' — ' + unguarded[0].trim() : ''}`);

  // Rescue path.
  ok(/list="LAN"/.test(b), 'the LAN interface list is populated (MAC access scope + firewall pivot)');
  ok(/in-interface-list="LAN"/.test(b), 'input is accepted from the LAN list');

  // DHCP survives.
  ok(/established,related,untracked/.test(b), 'connection-state includes untracked, so DHCP renewals are not dropped');

  // Phone home.
  ok(/start-time=startup/.test(b), 'a startup scheduler runs on every boot, including after a reset');
  ok(/\/provision\/config\//.test(b), 'the bootstrap phones home to the config endpoint, not the backup endpoint');
  ok(/serial-number/.test(b), 'it identifies itself by serial number');
  ok(/schema=2/.test(b), 'it declares the schema it expects back');

  // Removable.
  ok(/\$action = "apply"/.test(b) && /\$action = "revert"/.test(b), 'apply/revert branches exist, so the default can be removed cleanly');

  // WiFi is stage 2's job.
  ok(!/\/interface\/wifi|\/interface\/wireless/.test(b), 'the bootstrap configures no WiFi');

  // Small enough to be reviewed line by line.
  const dangerous = [/protected-routerboot\s*=\s*enabled/i, /boot-device\s*=\s*nand-only/i];
  ok(dangerous.every(re => !re.test(b)), 'the bootstrap removes no recovery path');

  ok(!/http:\/\//.test(b), 'it never falls back to plain HTTP');
}

// ---- the configuration --------------------------------------------------------------------------
{
  const r = buildRouterOS(AX2, AX2_MODEL, SETTINGS);
  const c = r.configuration.text;

  ok(c.includes('test-admin-pw'), 'the configuration DOES carry the admin password (that is the point)');
  ok(!c.includes(AX2.wg_private_key) || c.includes('private-key'), 'the WireGuard key is set through a wireguard command, not left loose');

  // Users before firewall: the order that guarantees a way back in.
  const userAt = c.search(/\/user (set|add)/);
  const fwAt = c.search(/\/ip firewall filter add/);
  ok(userAt !== -1 && fwAt !== -1 && userAt < fwAt, 'users are applied before firewall rules');

  // The overlay exists and the firewall accepts it.
  ok(/name="wg-mgmt"/.test(c), 'the WireGuard interface is created');
  ok(/in-interface="wg-mgmt"/.test(c), 'the firewall accepts input from the management tunnel');
  ok(/persistent-keepalive/.test(c), 'the tunnel keeps itself alive through NAT');

  // WiFi is guarded by stack, because an unguarded wrong menu aborts the import.
  ok(/:if \(\[:len \[\/interface\/wifi find\]\] > 0\)/.test(c), 'the wifi block is guarded by what the router actually has');
  ok(/on-error=\{\s*:log warning/.test(c), 'a wifi failure is contained instead of aborting the rest of the config');

  // Idempotent on a second run. A guard may sit on the same line or on the line above it (the
  // `:if ([:len [... find where ...]] = 0) do={` shape), so both are accepted.
  const lines = c.split('\n');
  const cUnguarded = lines.filter((l, i) => {
    if (!/^\s*\/[a-z/-]+ .*\badd\b/.test(l)) return false;
    if (/netinv-applied/.test(l)) return false;
    if (/find where/.test(l)) return false;
    const prev = lines[i - 1] || '';
    return !/:if \(\[:len \[/.test(prev);
  });
  ok(cUnguarded.length === 0, `every add in the configuration is guarded${cUnguarded.length ? ' — ' + cUnguarded[0].trim() : ''}`);

  // Nothing exposes management services to the internet.
  ok(/name="telnet"\] disabled=yes/.test(c), 'telnet is disabled');
  ok(/name="api"\] disabled=yes/.test(c), 'the API is disabled');
  ok(/in-interface-list="WAN" action=drop|action=drop in-interface-list="WAN"/.test(c), 'remaining WAN input is dropped');

  // It acks, so the platform records the reset and the retry can stop.
  ok(/\/provision\/ack\//.test(c), 'the configuration acks back to the platform');
}

// ---- invariants actually reject bad input -------------------------------------------------------
{
  // Hand a bootstrap a secret and it must refuse.
  const withSecret = buildRouterOS(AX2, AX2_MODEL, { ...SETTINGS });
  ok(withSecret.ok, 'the good case passes');

  const leaky = [
    '# fake', '/user set [find name=admin] password="hunter2"',
    '/interface list member add list=LAN interface=ether2',
    '/system scheduler add name=x start-time=startup on-event="/tool fetch url=https://x"'
  ].join('\n');
  const chk = checkBootstrap(leaky, {});
  ok(!chk.ok, 'a bootstrap containing a password is rejected');
  ok(chk.errors.some(e => /secret/i.test(e)), 'and the reason names the secret');

  // No LAN list → MAC access would be unscoped. Rejected.
  const noLan = ['/ip dhcp-client add interface=ether1', '/system scheduler add name=x start-time=startup on-event="/tool fetch url=https://x"'].join('\n');
  ok(!checkBootstrap(noLan, {}).ok, 'a bootstrap with no LAN list is rejected');

  // Firewall before users in stage 2 → rejected.
  const wrongOrder = [
    '/ip firewall filter add chain=input action=drop',
    '/user set [find name=admin] password="x"'
  ].join('\n');
  const c2 = checkConfiguration(wrongOrder, {});
  ok(!c2.ok, 'a configuration that applies firewall before users is rejected');

  // Unguarded wifi reference → rejected, because it would abort the import.
  const unguardedWifi = '/user set [find name=admin] password="x"\n/interface/wifi set [/interface/wifi find] ssid="y"';
  ok(!checkConfiguration(unguardedWifi, {}).ok, 'an unguarded wireless menu reference is rejected');
}

// ---- overlay decisions --------------------------------------------------------------------------
{
  const wg = overlayFor({ ...AX2 }, SETTINGS);
  ok(wg.kind === 'wireguard', 'a device with a key gets a WireGuard tunnel');

  // A ZeroTier device with no WireGuard key: we must say so rather than silently ship a
  // default config with no management path — that is the bug this whole design exists to kill.
  const zt = overlayFor({ mgmt_overlay: 'ZeroTier', mgmt_address: '10.9.9.9' }, SETTINGS);
  ok(zt.kind === 'none', 'a ZeroTier device without a WireGuard key gets no tunnel');
  ok(/management path/i.test(zt.reason || ''), 'and it says plainly that a reset would lose the management path');

  // A ZeroTier device that DOES have a key still gets a tunnel, so resetting cannot strand it.
  const ztKeyed = overlayFor({ mgmt_overlay: 'ZeroTier', mgmt_address: '10.9.9.9', wg_private_key: AX2.wg_private_key }, SETTINGS);
  ok(ztKeyed.kind === 'wireguard', 'a ZeroTier device with WireGuard keys still gets a tunnel on reset');

  // Missing platform settings must degrade with a reason, not crash.
  const noEndpoint = overlayFor({ ...AX2 }, { ...SETTINGS, wgEndpoint: '' });
  ok(noEndpoint.kind === 'none' && /endpoint/i.test(noEndpoint.reason), 'a missing endpoint is reported, not thrown');
}

// ---- endpoint parsing ---------------------------------------------------------------------------
{
  ok(splitEndpoint('vps.geekitek.com:51820').port === '51820', 'host:port splits');
  ok(splitEndpoint('vps.geekitek.com').port === '51820', 'a bare host defaults to 51820');
  ok(splitEndpoint('vps.geekitek.com').host === 'vps.geekitek.com', 'a bare host is kept whole');

  // Services can be split across hosts, so the platform URL must never be inferred from the
  // tunnel endpoint (or the reverse).
  const settings = settingsFrom((k) => ({ public_base_url: 'https://management.geekitek.com', wg_endpoint: 'tunnel.geekitek.com:51820' }[k]));
  ok(settings.publicBaseUrl === 'https://management.geekitek.com', 'the platform URL is its own setting');
  ok(settings.wgEndpoint === 'tunnel.geekitek.com:51820', 'the tunnel endpoint is a separate setting');
  ok(settings.publicBaseUrl !== settings.wgEndpoint, 'the two are not derived from each other');
}

// ---- degenerate devices -------------------------------------------------------------------------
{
  // No serial, no name, no roles: must still produce something valid or refuse loudly.
  const bare = buildRouterOS({ id: 99, name: '', serial: '' }, { model: 'hAP ax2', has_wifi: 1 }, SETTINGS);
  ok(typeof bare.bootstrap.text === 'string' && bare.bootstrap.text.length > 100, 'a device with almost no data still yields a bootstrap');
  ok(!bare.ok ? bare.bootstrap.errors.length + bare.configuration.errors.length > 0 : true,
    'and any refusal comes with a reason');

  // No settings at all: no phone-home, and it must say so rather than emit a broken fetch.
  const noSettings = buildRouterOS(AX2, AX2_MODEL, { publicBaseUrl: '', provisionToken: '' });
  ok(/cannot phone home/.test(noSettings.bootstrap.text), 'with no platform settings it says the router cannot phone home');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
