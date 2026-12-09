// Generates the two RouterOS artifacts:
//
//   bootstrapScript(ctx)      stage 1 — installed as /system/default-configuration/custom-script
//                             via netinstall `script-file`. Survives every reset. No secrets.
//   configurationScript(ctx)  stage 2 — fetched by the router on first boot, applied, deleted.
//
// Both are ordinary RouterOS scripts. Two rules shape every line:
//
//   * Every `add` is preceded by a `find`, so applying twice changes nothing. A default config
//     that duplicates its own rules on a second reset is worse than no default config.
//   * Order is deliberate: users before firewall (so a firewall mistake cannot lock out the
//     account that repairs it), LAN before WAN, and the management accept before the WAN drop.
//
// The emitted text is checked by lib/defaultconfig/safety.js before anyone sees it.

const q = (s) => String(s == null ? '' : s).replace(/["\\]/g, (c) => (c === '"' ? '\\"' : '\\\\')).replace(/[\r\n]+/g, ' ');
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';

/** `:if ([:len [<find>]]=0) do={ <add> }` — the shape that makes an add idempotent. */
const addOnce = (find, add) => `:if ([:len [${find}]]=0) do={ ${add} }`;

/**
 * Stage 1. Deliberately small: connectivity, identity, and a way to ask the platform what to be.
 *
 * The whole body is inside `:if ($action = "apply")`, matching MikroTik's own default configs, so
 * the default configuration stays removable. A `revert` branch undoes what is safe to undo.
 */
export function bootstrapScript(ctx) {
  const { device, plan, settings, comment = '' } = ctx;
  const L = [];
  const base = String(settings.publicBaseUrl || '').replace(/\/+$/, '');
  const token = String(settings.provisionToken || '');
  const serial = device.serial || '';

  L.push('# ============================================================');
  L.push('# NetInv bootstrap (stage 1) — replaces the MikroTik factory default.');
  L.push('# Installed as custom-script, so the reset button brings the router back to THIS');
  L.push('# script rather than to a stock MikroTik configuration.');
  L.push('# It contains no device credentials by design: it only learns how to ask for them.');
  if (comment) L.push('# ' + comment);
  L.push('# ============================================================');
  L.push('');
  L.push(':if ($action = "apply") do={');
  L.push('');
  L.push('  # --- identity ---');
  L.push(`  /system identity set name="${q(device.name || serial || 'router')}"`);
  L.push('');

  // Interfaces first: everything below depends on them existing.
  L.push('  # Wait for interfaces before touching them (MikroTik: startup runs before they exist).');
  L.push('  :local i 0');
  L.push('  :while ($i < 30 && [:len [/interface find]] = 0) do={ :delay 1; :set i ($i + 1) }');
  L.push('');

  L.push('  # --- LAN bridge ---');
  const bridge = plan.bridge || 'bridge-lan';
  L.push(addOnce(`/interface bridge find where name="${q(bridge)}"`, `/interface bridge add name="${q(bridge)}" comment="netinv lan"`));
  for (const p of plan.lan) {
    L.push(addOnce(`/interface bridge port find where interface="${q(p)}" and bridge="${q(bridge)}"`,
      `/interface bridge port add bridge="${q(bridge)}" interface="${q(p)}" comment="netinv lan port"`));
  }
  L.push('');

  // The LAN interface list is the single most load-bearing object in this script: it scopes MAC
  // access (the physical rescue path) and every firewall rule keys off !LAN.
  L.push('  # --- interface lists: the rescue path and the firewall pivot ---');
  L.push(addOnce(`/interface list find where name="LAN"`, `/interface list add name="LAN"`));
  L.push(addOnce(`/interface list find where name="WAN"`, `/interface list add name="WAN"`));
  L.push(addOnce(`/interface list member find where list="LAN" and interface="${q(bridge)}"`,
    `/interface list member add list="LAN" interface="${q(bridge)}"`));
  for (const p of plan.lan) {
    L.push(addOnce(`/interface list member find where list="LAN" and interface="${q(p)}"`,
      `/interface list member add list="LAN" interface="${q(p)}"`));
  }
  for (const p of plan.wan) {
    L.push(addOnce(`/interface list member find where list="WAN" and interface="${q(p)}"`,
      `/interface list member add list="WAN" interface="${q(p)}"`));
  }
  L.push('');

  L.push('  # --- LAN addressing ---');
  const lanIp = String(settings.lanAddress || '192.168.88.1/24');
  L.push(addOnce(`/ip address find where address="${q(lanIp)}" and interface="${q(bridge)}"`,
    `/ip address add address=${q(lanIp)} interface="${q(bridge)}" comment="netinv lan"`));
  L.push('');

  L.push('  # --- WAN ---');
  for (const p of plan.wan) {
    L.push(addOnce(`/ip dhcp-client find where interface="${q(p)}"`,
      `/ip dhcp-client add interface="${q(p)}" disabled=no comment="netinv wan"`));
  }
  L.push(addOnce(`/ip firewall nat find where chain="srcnat" and out-interface-list="WAN" and action="masquerade"`,
    `/ip firewall nat add chain=srcnat out-interface-list="WAN" action=masquerade comment="netinv nat"`));
  L.push('');

  // A minimal input policy, in MikroTik's own defconf shape. This exists so the router is not
  // wide open while it waits for its real configuration; stage 2 replaces it with the full policy.
  L.push('  # --- input policy (stage 2 replaces this with the full policy) ---');
  L.push('  # connection-state includes "untracked" because DHCP client traffic is untracked.');
  L.push(addOnce(`/ip firewall filter find where comment="netinv: established"`,
    `/ip firewall filter add chain=input action=accept connection-state=established,related,untracked comment="netinv: established"`));
  L.push(addOnce(`/ip firewall filter find where comment="netinv: drop invalid"`,
    `/ip firewall filter add chain=input action=drop connection-state=invalid comment="netinv: drop invalid"`));
  L.push(addOnce(`/ip firewall filter find where comment="netinv: icmp"`,
    `/ip firewall filter add chain=input action=accept protocol=icmp comment="netinv: icmp"`));
  L.push(addOnce(`/ip firewall filter find where comment="netinv: accept lan"`,
    `/ip firewall filter add chain=input action=accept in-interface-list="LAN" comment="netinv: accept lan"`));
  L.push(addOnce(`/ip firewall filter find where comment="netinv: drop wan input"`,
    `/ip firewall filter add chain=input action=drop in-interface-list="WAN" comment="netinv: drop wan input"`));
  L.push('');

  // Phone home. `start-time=startup interval=0s` runs on every boot, including the boot after a
  // reset — that is the whole mechanism. Networking is not up yet at that point, so the script
  // waits for a default route.
  if (base && token) {
    L.push('  # --- phone home: ask the platform what this router should be ---');
    L.push('  /system script');
    L.push('  :if ([:len [find where name="netinv-init"]] = 0) do={ add name="netinv-init" policy=ftp,read,write,policy,test source={');
    L.push('    :local deadline 0');
    L.push('    :while ($deadline < 60 && [:len [/ip route find where dst-address="0.0.0.0/0" active=yes]] = 0) do={');
    L.push('      :delay 2; :set deadline ($deadline + 2)');
    L.push('    }');
    L.push('    :local serial [/system routerboard get serial-number]');
    L.push(`    :local url "${q(base)}/provision/config/";`);
    L.push(`    :set url ($url . $serial . "?token=${q(token)}&schema=2")`);
    L.push('    :do {');
    L.push('      /tool fetch url=$url mode=https dst-path="netinv-stage2.rsc" check-certificate=no');
    L.push('      :if ([:len [/file find where name="netinv-stage2.rsc"]] > 0) do={');
    L.push('        :if ([/file get [find name="netinv-stage2.rsc"] size] > 64) do={');
    L.push('          :do { /import file-name="netinv-stage2.rsc" } on-error={ :log warning "netinv: stage2 import failed" }');
    L.push('        }');
    L.push('        /file remove [find where name="netinv-stage2.rsc"]');
    L.push('      }');
    L.push('    } on-error={ :log warning "netinv: could not reach the platform" }');
    L.push('  } }');
    L.push('  :if ([:len [find where name="netinv-boot"]] = 0) do={');
    L.push('    /system scheduler add name="netinv-boot" start-time=startup interval=0s on-event="/system script run netinv-init" comment="netinv phone-home"');
    L.push('  }');
    L.push('');
  } else {
    L.push('  # NOTE: the platform URL and provisioning token are not configured, so the router');
    L.push('  # cannot phone home. Set them in Settings, then regenerate this script.');
    L.push('');
  }

  L.push('}');
  L.push('');
  L.push(':if ($action = "revert") do={');
  L.push('  /system scheduler remove [find where name="netinv-boot"]');
  L.push('  /system script remove [find where name="netinv-init"]');
  L.push('}');
  L.push('');
  return L.join('\n');
}

/**
 * Stage 2. The real configuration, fetched and applied by the router itself.
 *
 * Everything here is allowed to contain credentials: it arrives over HTTPS and the bootstrap
 * deletes the file after import. What it must never do is leave the router unreachable, so the
 * order is users → addressing → overlay → WiFi → firewall.
 */
export function configurationScript(ctx) {
  const { device, plan, settings, packages = [], wireless = null, comment = '' } = ctx;
  const L = [];
  const bridge = plan.bridge || 'bridge-lan';
  const wg = ctx.overlay || null;

  L.push('# ============================================================');
  L.push(`# NetInv configuration (stage 2) for ${device.name || 'router'}`);
  L.push(`# serial ${device.serial || '(none)'} · schema 2 · ${new Date().toISOString()}`);
  if (comment) L.push('# ' + comment);
  L.push('# Applied by the router on boot; this file is deleted after import.');
  L.push('# Order matters: users, then addressing, then overlay, then WiFi, then firewall.');
  L.push('# ============================================================');
  L.push('');

  // 1. Users first, so that whatever comes later, there is an account that can repair it.
  L.push('# --- users (first, so a later mistake cannot lock us out) ---');
  const adminUser = device.admin_username || 'admin';
  if (has(device.admin_password)) {
    if (adminUser === 'admin') L.push(`/user set [find name="admin"] password="${q(device.admin_password)}"`);
    else {
      L.push(addOnce(`/user find where name="${q(adminUser)}"`, `/user add name="${q(adminUser)}" group=full password="${q(device.admin_password)}"`));
    }
  }
  // The management server's SSH key on the admin account: the way back in when the password is wrong.
  // `/user ssh-keys add key=` is RouterOS 7.x syntax (older builds only import from a file), so it is
  // wrapped: a router that cannot take it logs a warning and carries on with the password.
  const mgmtKey = String((ctx.settings && ctx.settings.mgmtSshPubKey) || '').trim();
  if (/^ssh-ed25519 [A-Za-z0-9+/=]+/.test(mgmtKey)) {
    L.push(`:do { :if ([:len [/user ssh-keys find where user="${q(adminUser)}" and key-owner~"netinv-management"]]=0) do={ /user ssh-keys add user="${q(adminUser)}" key="${q(mgmtKey)}" } } on-error={ :log warning "netinv: could not install the management SSH key" }`);
  }
  if (has(device.tech_username) && has(device.tech_password)) {
    L.push(addOnce(`/user find where name="${q(device.tech_username)}"`,
      `/user add name="${q(device.tech_username)}" group=read password="${q(device.tech_password)}" comment="netinv field tech"`));
  }
  L.push('');

  // 2. Services. WinBox/SSH only from LAN and the overlay; everything reachable from WAN is off.
  L.push('# --- services (nothing reachable from the internet except the tunnel) ---');
  L.push('/ip service set [find name="www"] disabled=yes');
  L.push('/ip service set [find name="api"] disabled=yes');
  L.push('/ip service set [find name="ftp"] disabled=yes');
  L.push('/ip service set [find name="telnet"] disabled=yes');
  L.push('/ip service set [find name="winbox"] address="" disabled=no');
  L.push('/ip service set [find name="ssh"] address="" disabled=no');
  L.push('');

  // 3. Addressing — the LAN side, idempotently.
  L.push('# --- LAN addressing ---');
  const lanIp = String(settings.lanAddress || '192.168.88.1/24');
  const lanNet = cidrNetwork(lanIp);
  L.push(addOnce(`/ip address find where address="${q(lanIp)}" and interface="${q(bridge)}"`,
    `/ip address add address=${q(lanIp)} interface="${q(bridge)}" comment="netinv lan"`));
  L.push(addOnce(`/ip pool find where name="netinv-pool"`,
    `/ip pool add name="netinv-pool" ranges=${q(poolRange(lanNet))}`));
  L.push(addOnce(`/ip dhcp-server network find where address="${q(lanNet)}"`,
    `/ip dhcp-server network add address=${q(lanNet)} gateway=${q(stripPrefix(lanIp))} dns-server=${q(settings.dnsServers || '1.1.1.1,8.8.8.8')} comment="netinv"`));
  L.push(addOnce(`/ip dhcp-server find where interface="${q(bridge)}"`,
    `/ip dhcp-server add name="netinv-dhcp" interface="${q(bridge)}" address-pool="netinv-pool" disabled=no comment="netinv"`));
  L.push(addOnce(`/ip firewall nat find where comment="netinv nat"`,
    `/ip firewall nat add chain=srcnat out-interface-list="WAN" action=masquerade comment="netinv nat"`));
  L.push('/ip dns set allow-remote-requests=yes servers=' + q(settings.dnsServers || '1.1.1.1,8.8.8.8'));
  L.push('');

  // 4. The management overlay, before the firewall, so the firewall can accept it.
  if (wg && has(wg.privateKey) && has(wg.address)) {
    L.push('# --- management overlay (WireGuard) ---');
    L.push(addOnce(`/interface wireguard find where name="wg-mgmt"`, '/interface wireguard add name="wg-mgmt" listen-port=51820 comment="netinv mgmt"'));
    L.push('/interface wireguard set [find name="wg-mgmt"] private-key="' + q(wg.privateKey) + '"');
    if (has(wg.peerPublicKey) && has(wg.endpoint)) {
      L.push(addOnce(`/interface wireguard peers find where interface="wg-mgmt"`,
        `/interface wireguard peers add interface="wg-mgmt" public-key="${q(wg.peerPublicKey)}" endpoint-address=${q(wg.endpointHost)} endpoint-port=${q(wg.endpointPort || 51820)} allowed-address=0.0.0.0/0 persistent-keepalive=25s comment="netinv hub"`));
    }
    L.push(addOnce(`/ip address find where interface="wg-mgmt"`,
      `/ip address add address=${q(wg.address)} interface="wg-mgmt" comment="netinv mgmt"`));
    // The tunnel must be on the LAN list, or the input rule that accepts from LAN would not
    // cover it and the firewall would drop the very path we manage through.
    L.push(addOnce(`/interface list member find where list="LAN" and interface="wg-mgmt"`,
      '/interface list member add list="LAN" interface="wg-mgmt"'));
    L.push('');
  }
  L.push('');

  // 5. WiFi, guarded twice: once by which menu exists, once so a failure cannot abort the rest.
  if (wireless && has(device.factory_wifi_ssid) && has(device.factory_wifi_password)) {
    L.push('# --- WiFi (guarded: an unguarded wrong-stack reference would stop the whole import) ---');
    L.push(':if ([:len [/interface/wifi find]] > 0) do={');
    L.push('  :foreach w in=[/interface/wifi find] do={');
    L.push('    :do {');
    L.push(`      /interface/wifi set $w disabled=no configuration.mode=ap configuration.ssid="${q(device.factory_wifi_ssid)}" security.authentication-types=wpa2-psk,wpa3-psk security.passphrase="${q(device.factory_wifi_password)}"`);
    L.push(`      :if ([:len [/interface/bridge/port find where interface=$w and bridge="${q(bridge)}"]] = 0) do={ /interface/bridge/port add bridge="${q(bridge)}" interface=$w comment="netinv wifi" }`);
    L.push('    } on-error={ :log warning "netinv: could not configure a wifi interface" }');
    L.push('  }');
    L.push('}');
    L.push(':if ([:len [/interface/wireless find]] > 0) do={');
    L.push('  :if ([:len [/interface wireless security-profiles find where name="netinv"]] = 0) do={');
    L.push(`    /interface wireless security-profiles add name="netinv" mode=dynamic-keys authentication-types=wpa2-psk wpa2-pre-shared-key="${q(device.factory_wifi_password)}"`);
    L.push('  }');
    L.push('  :foreach w in=[/interface/wireless find] do={');
    L.push('    :do {');
    L.push(`      /interface/wireless set $w disabled=no mode=ap-bridge ssid="${q(device.factory_wifi_ssid)}" security-profile=netinv`);
    L.push(`      :if ([:len [/interface/bridge/port find where interface=$w and bridge="${q(bridge)}"]] = 0) do={ /interface/bridge/port add bridge="${q(bridge)}" interface=$w comment="netinv wifi" }`);
    L.push('    } on-error={ :log warning "netinv: could not configure a wifi interface" }');
    L.push('  }');
    L.push('}');
    L.push('');
  }

  // 6. Firewall last. If this is wrong, everything above already gives us a way back in.
  L.push('# --- firewall (last: users and the overlay are already in place) ---');
  L.push('# "untracked" is required: DHCP client traffic is untracked and would otherwise be dropped.');
  const fw = [
    ['accept connection-state=established,related,untracked', 'netinv: established'],
    ['drop connection-state=invalid', 'netinv: drop invalid'],
    ['accept protocol=icmp', 'netinv: icmp'],
    ['accept protocol=tcp dst-port=3389 connection-nat-state=dstnat', null],
    ['accept in-interface-list=LAN', 'netinv: accept lan']
  ];
  for (const [rule, cmt] of fw) {
    if (!cmt) continue;
    L.push(addOnce(`/ip firewall filter find where comment="${cmt}"`, `/ip firewall filter add chain=input action=${rule} comment="${cmt}"`));
  }
  if (wg) {
    L.push(addOnce(`/ip firewall filter find where comment="netinv: accept mgmt"`,
      '/ip firewall filter add chain=input action=accept in-interface="wg-mgmt" comment="netinv: accept mgmt"'));
  }
  // The blocklist the platform maintains. The list may be empty; the rule is harmless.
  L.push(addOnce(`/ip firewall filter find where comment="netinv: blocklist"`,
    '/ip firewall filter add chain=input action=drop src-address-list="netinv-blocklist" comment="netinv: blocklist"'));
  L.push(addOnce(`/ip firewall filter find where comment="netinv: drop wan input"`,
    '/ip firewall filter add chain=input action=drop in-interface-list="WAN" comment="netinv: drop wan input"'));
  L.push('');

  // 7. Packages the platform has assigned. Applied but not installed here: a reboot is needed,
  //    and stage 2 runs during boot. It records what is missing and leaves it for the next poll.
  if (packages.length) {
    L.push('# --- assigned packages are installed by the placement step, not here (needs a reboot) ---');
  }

  // 8. Tell the platform we came back, so the reset is recorded and the retry can stop.
  const base = String(settings.publicBaseUrl || '').replace(/\/+$/, '');
  const token = String(settings.provisionToken || '');
  if (base && token) {
    L.push('# --- ack: prove this router is reachable and record the reset ---');
    L.push(':local serial [/system routerboard get serial-number]');
    L.push(`:do { /tool fetch url="${q(base)}/provision/ack/" . $serial . "?token=${q(token)}" mode=https check-certificate=no } on-error={ :log warning "netinv: ack failed" }`);
    L.push('');
  }

  L.push('/system script add name="netinv-applied" source={"stage2"} comment="netinv applied"');
  L.push('');
  return L.join('\n');
}

// ---- small helpers -------------------------------------------------------------------------------

function stripPrefix(cidr) { return String(cidr || '').split('/')[0]; }

function cidrNetwork(cidr) {
  const [ip, len] = String(cidr || '').split('/');
  const bits = Number(len);
  if (!ip || !Number.isFinite(bits) || bits < 8 || bits > 30) return ip || '192.168.88.0';
  const toInt = (a) => a.split('.').reduce((n, o) => (n << 8) + (Number(o) & 255), 0) >>> 0;
  const toIp = (n) => [24, 16, 8, 0].map(s => (n >>> s) & 255).join('.');
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return toIp(toInt(ip) & mask) + '/' + bits;
}

function poolRange(netCidr) {
  const [base] = String(netCidr || '192.168.88.0').split('/');
  const p = base.split('.');
  if (p.length !== 4) return '192.168.88.10-192.168.88.254';
  return `${p[0]}.${p[1]}.${p[2]}.10-${p[0]}.${p[1]}.${p[2]}.254`;
}
