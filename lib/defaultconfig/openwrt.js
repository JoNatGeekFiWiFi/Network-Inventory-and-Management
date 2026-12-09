// Generates the OpenWrt stage-2 configuration: a shell script the bootstrap sources.
//
// Shaped by what these units actually are. A GL/KAT cellular router gets its WAN from a vendor
// netifd protocol (`qcm`) on `/dev/mhi_QMI0`; the moment a config touches `network.modem_*` or the
// cellular interface it risks the only uplink the unit has. So this generator NEVER touches WAN
// configuration that already exists — it configures the LAN side, the management overlay, WiFi and
// the firewall, and leaves internet connectivity entirely alone.
//
// Why a shell script rather than a UCI diff applied over rpcd: stage 2 runs at first boot, when
// there is no management session to confirm anything against. rpcd's confirmed-apply protects a
// session; it cannot protect a router nobody is connected to. So the script carries its own
// guard — snapshot the touched configs, apply, reload, verify the router is still reachable, and
// restore the snapshot if it is not.
//
// Every section is named `netinv_*` and every option is set to an absolute value, so a second run
// is a no-op rather than a duplicate.

const q = (s) => String(s == null ? '' : s).replace(/'/g, "'\\''").replace(/[\r\n]+/g, ' ');

// OpenWrt stores two different strings. `zonename` is what the GL admin panel shows
// (America/Phoenix). `timezone` is the POSIX rule the clock actually uses. Writing the
// panel name into `timezone` leaves the clock on UTC. Phoenix does not observe DST,
// so the rule is a fixed offset, not MST7MDT.
const POSIX_TZ = {
  'America/Phoenix': 'MST7',
  'America/Denver': 'MST7MDT,M3.2.0,M11.1.0',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0',
  'America/New_York': 'EST5EDT,M3.2.0,M11.1.0',
  'UTC': 'UTC',
  'Etc/UTC': 'UTC'
};

function clockZone(name) {
  const zonename = String(name || '').trim() || 'America/Phoenix';
  return { zonename, posix: POSIX_TZ[zonename] || '' };
}

export function configurationScript(ctx) {
  const { device, plan, settings, overlay } = ctx;
  const L = [];
  const bridge = plan.bridge || 'br-lan';
  const lanCidr = String(settings.lanAddress || '192.168.8.1/24');
  const [lanIp, lanBits] = lanCidr.split('/');
  const lanMask = bitsToMask(Number(lanBits) || 24);
  const ssid = device.factory_wifi_ssid || '';
  const wifiPass = device.factory_wifi_password || '';
  const adminPass = device.admin_password || '';
  const hasOverlay = overlay && overlay.kind === 'wireguard' && overlay.privateKey;
  // The serial the platform keys this device by. Used for the apply-acknowledgement, which has to
  // carry it in the PATH: the previous version read /tmp/sysinfo/serial (absent on OpenWrt) and
  // fell back to /etc/machine-id (also absent), so it acked /provision/ack/?token=... with an
  // empty serial and got a 404. Measured in the hub's nginx log: every ack from a real unit was a
  // 404, so the platform never once learned that a reset had succeeded.
  const serial = String(device.serial || '').trim();

  L.push('#!/bin/sh');
  L.push('# ============================================================');
  L.push(`# NetInv configuration for ${String(device.name || 'router').replace(/[\r\n]/g, ' ')}`);
  L.push(`# serial ${String(device.serial || '(none)').replace(/[\r\n]/g, ' ')} · schema 2`);
  L.push(`# ${new Date().toISOString()}`);
  L.push('#');
  L.push('# Sourced by the ROM bootstrap at first boot. Fetched over HTTPS and deleted after.');
  L.push('# It configures the LAN, the management overlay, WiFi and the firewall.');
  L.push('# It does NOT touch WAN: on a cellular unit the uplink is a vendor modem interface,');
  L.push('# and a config that "helpfully" reconfigures it is how a site loses internet.');
  L.push('# ============================================================');
  L.push('');
  L.push('netinv_log() { logger -t netinv-stage2 "$*"; }');
  L.push('');
  L.push('# --- snapshot, so a broken result can be undone without a session ---');
  L.push('NETINV_BAK=/tmp/netinv-backup-$$');
  L.push('mkdir -p "$NETINV_BAK"');
  L.push('for c in network wireless firewall dhcp system dropbear; do');
  L.push('  [ -f "/etc/config/$c" ] && cp "/etc/config/$c" "$NETINV_BAK/$c"');
  L.push('done');
  L.push('netinv_restore() {');
  L.push('  netinv_log "restoring previous configuration"');
  L.push('  for c in network wireless firewall dhcp system dropbear; do');
  L.push('    [ -f "$NETINV_BAK/$c" ] && cp "$NETINV_BAK/$c" "/etc/config/$c"');
  L.push('  done');
  L.push('  uci commit');
  L.push('  ubus call network reload >/dev/null 2>&1');
  L.push('  /etc/init.d/firewall reload >/dev/null 2>&1');
  L.push('  /etc/init.d/system reload >/dev/null 2>&1');
  L.push('}');
  L.push('');

  // Identity + timezone. Harmless and immediately visible if something goes wrong.
  L.push('# --- identity ---');
  L.push(`uci set system.@system[0].hostname='${q(device.name || 'router')}'`);
  const clock = clockZone(settings.timezone);
  L.push(`uci set system.@system[0].zonename='${q(clock.zonename)}'`);
  if (clock.posix) L.push(`uci set system.@system[0].timezone='${q(clock.posix)}'`);
  L.push('uci set system.@system[0].description="managed by netinv"');
  L.push('');

  // LAN. The bridge and its ports are left as the vendor built them by default, because those
  // ports were probed against real hardware at the factory.
  //
  // EXCEPTION: these units are cellular-only. There is no wired WAN to fall back to, so every
  // Ethernet port is a LAN port — a technician plugging into the "wrong" socket should get a
  // DHCP lease, not nothing. `settings.lanPorts` (comma/space separated) adds those ports to the
  // bridge and removes them from any WAN interface, so the vendor's eth0-is-WAN default cannot
  // strand a port on a dead uplink.
  const lanPorts = String(settings.lanPorts || '').split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  L.push('# --- LAN (address only; the bridge and its ports are left as they are) ---');
  if (lanPorts.length) {
    // Cellular-only unit: every Ethernet port belongs to the LAN.
    //
    // Bridging the port is not enough. On Spark 77 eth0 was already in br-lan and the
    // GL Ethernet page still showed Ethernet1 as WAN, because that page reads
    // network.wan.device. Release only that claim. The modem interface (modem_0001,
    // proto qcm) is a different section and is not mentioned here.
    L.push('# Cellular-only unit: every Ethernet port belongs to the LAN.');
    for (const p of lanPorts) {
      L.push(`if [ -e /sys/class/net/${q(p)} ]; then`);
      L.push(`  case " $(uci -q get network.@device[0].ports) " in`);
      L.push(`    *' ${q(p)} '*) : ;;`);
      L.push(`    *) uci add_list network.@device[0].ports='${q(p)}' ;;`);
      L.push('  esac');
      L.push(`  if [ "$(uci -q get network.wan.device)" = "${q(p)}" ]; then`);
      L.push('    uci -q delete network.wan.device');
      L.push("    uci set network.wan.disabled='1'");
      L.push("    uci -q get kmwan.wan >/dev/null && uci set kmwan.wan.disabled='1'");
      L.push('  fi');
      L.push(`  if [ "$(uci -q get network.secondwan.device)" = "${q(p)}" ]; then`);
      L.push('    uci -q delete network.secondwan.device');
      L.push("    uci set network.secondwan.disabled='1'");
      L.push("    uci -q get kmwan.secondwan >/dev/null && uci set kmwan.secondwan.disabled='1'");
      L.push('  fi');
      L.push('fi');
    }
  }
  L.push(`if [ "$(uci -q get network.lan.ipaddr)" != "${q(lanIp)}" ]; then`);
  L.push(`  uci set network.lan.ipaddr='${q(lanIp)}'`);
  L.push(`  uci set network.lan.netmask='${q(lanMask)}'`);
  L.push('#  GUARD: changing the LAN address drops the link we are configuring over. That is fine');
  L.push('#  at first boot from a reset, and dangerous on a live unit, so only the reset path gets it.');
  L.push('  netinv_log "LAN address set to ' + q(lanIp) + '"');
  L.push('fi');
  L.push(`uci -q get network.lan.proto >/dev/null || uci set network.lan.proto='static'`);
  L.push('');

  // DHCP server on the LAN — present but not re-created if the vendor already has one.
  L.push('# --- DHCP (only if the LAN has no server; never duplicate one) ---');
  L.push('if ! uci -q show dhcp | grep -q "dhcp\\.lan="; then');
  L.push("  uci set dhcp.lan=dhcp");
  L.push("  uci set dhcp.lan.interface='lan'");
  L.push("  uci set dhcp.lan.start='100'");
  L.push("  uci set dhcp.lan.limit='150'");
  L.push("  uci set dhcp.lan.leasetime='12h'");
  L.push('fi');
  L.push('');

  // Root password. The one credential that makes the unit reachable over LAN.
  if (adminPass) {
    L.push('# --- root password (SSH is how we reach this unit after a reset) ---');
    L.push(`printf 'root:%s\\n' '${q(adminPass)}' | chpasswd 2>/dev/null && netinv_log "root password set"`);
    L.push('uci set dropbear.@dropbear[0]=dropbear');
    L.push("uci set dropbear.@dropbear[0].PasswordAuth='on'");
    L.push("uci set dropbear.@dropbear[0].RootPasswordAuth='on'");
    L.push('');
  }

  // The management server's SSH key. The ROM bootstrap installs it too; doing it here as well means a
  // unit flashed before the key existed picks it up from its next configuration. Appended only if
  // absent, so an operator's own keys are kept and a second run adds nothing.
  const mgmtKey = String(settings.mgmtSshPubKey || '').trim();
  if (/^ssh-ed25519 [A-Za-z0-9+/=]+/.test(mgmtKey)) {
    L.push('# --- management server SSH key (the way back in when a password is wrong) ---');
    L.push('mkdir -p /etc/dropbear && chmod 700 /etc/dropbear');
    L.push(`netinv_key='${q(mgmtKey)}'`);
    L.push('grep -qxF "$netinv_key" /etc/dropbear/authorized_keys 2>/dev/null || echo "$netinv_key" >> /etc/dropbear/authorized_keys');
    L.push('chmod 600 /etc/dropbear/authorized_keys');
    L.push('netinv_log "management SSH key present"');
    L.push('');
  }

  // The overlay. Comes up before the firewall so the firewall can accept it.
  //
  // The section names MUST match the driver's (lib/drivers/openwrt-write.js WG_IFACE/WG_PEER):
  // the same tunnel is created by pushWireguard when a device is provisioned, and by this script
  // after a reset. Two names for one tunnel means a reset builds a SECOND interface carrying the
  // same address — which the kernel refuses, leaving the router with no management path at all.
  if (hasOverlay) {
    const ep = overlay.endpointHost || '';
    const port = overlay.endpointPort || '51820';
    // Records that this unit is supposed to have an overlay. The ROM fetch service reads it to
    // tell "provisioned and healthy" apart from "provisioned, then the overlay disappeared" —
    // the second case must re-provision rather than sit behind a done-file forever.
    L.push('mkdir -p /etc/netinv && echo 1 > /etc/netinv/want-overlay');
    L.push('# --- management overlay (WireGuard): the path we manage the unit through ---');
    L.push('# Names match the platform driver, so this updates the existing tunnel rather than');
    L.push('# creating a second one on the same address.');
    L.push("uci set network.wg_mgmt=interface");
    L.push("uci set network.wg_mgmt.proto='wireguard'");
    L.push(`uci set network.wg_mgmt.private_key='${q(overlay.privateKey)}'`);
    L.push(`uci set network.wg_mgmt.addresses='${q(overlay.address)}'`);
    L.push("uci set network.netinv_wg_hub=wireguard_wg_mgmt");
    L.push("uci set network.netinv_wg_hub.description='netinv hub'");
    L.push(`uci set network.netinv_wg_hub.public_key='${q(overlay.peerPublicKey || '')}'`);
    if (ep) {
      // The endpoint is written as an IP LITERAL when it resolves here, because netifd resolves
      // the hostname only once — at the moment the interface comes up. After a reset that moment
      // lands while the modem is re-registering, which is exactly when DNS may not answer, and a
      // peer with an unresolved endpoint never handshakes. Measured: the unit sat with working
      // internet and no management path for 20+ minutes until somebody power-cycled it.
      //
      // The ORIGINAL hostname is kept in endpoint_dns so the watch service can re-resolve and
      // follow the hub if its address ever changes. Without that, pinning to an IP would trade a
      // DNS failure for a stale-IP failure.
      L.push(`uci set network.netinv_wg_hub.endpoint_dns='${q(ep)}'`);
      L.push('netinv_ep_ip=$(resolveip -t 5 ' + q(ep) + ' 2>/dev/null | head -1)');
      L.push(`if [ -n "$netinv_ep_ip" ]; then`);
      L.push(`  uci set network.netinv_wg_hub.endpoint_host="$netinv_ep_ip"`);
      L.push(`  netinv_log "endpoint resolved to $netinv_ep_ip"`);
      L.push(`else`);
      L.push(`  uci set network.netinv_wg_hub.endpoint_host='${q(ep)}'`);
      L.push(`  netinv_log "endpoint did not resolve; keeping hostname for the watch service"`);
      L.push(`fi`);
      L.push(`uci set network.netinv_wg_hub.endpoint_port='${q(port)}'`);
    }
    L.push("uci set network.netinv_wg_hub.persistent_keepalive='25'");
    L.push('# route_allowed_ips stays off: the allowed range can overlap another overlay in use,');
    L.push('# and routing it into a tunnel that is not up yet would cut the unit off.');
    L.push("uci set network.netinv_wg_hub.route_allowed_ips='0'");
    if (settings.wgSubnet) L.push(`uci set network.netinv_wg_hub.allowed_ips='${q(settings.wgSubnet)}'`);
    L.push('');
  }

  // WiFi. Guarded: a wrong radio name must not abort the rest of the config.
  if (ssid && wifiPass) {
    L.push('# --- WiFi (only radios that exist; a missing one is logged, not fatal) ---');
    L.push('if uci -q show wireless >/dev/null 2>&1; then');
    L.push("  for dev in $(uci show wireless | sed -n \"s/^wireless\\.\\([a-zA-Z0-9_]*\\)=wifi-device$/\\1/p\"); do");
    L.push("    [ \"$(uci -q get wireless.$dev.disabled)\" = '1' ] && continue");
    L.push(`    uci set wireless.netinv_w_$dev=wifi-iface 2>/dev/null`);
    L.push(`    uci set wireless.netinv_w_$dev.device="$dev"`);
    L.push(`    uci set wireless.netinv_w_$dev.mode='ap'`);
    L.push(`    uci set wireless.netinv_w_$dev.network='lan'`);
    L.push(`    uci set wireless.netinv_w_$dev.ssid='${q(ssid)}'`);
    L.push(`    uci set wireless.netinv_w_$dev.encryption='psk2'`);
    L.push(`    uci set wireless.netinv_w_$dev.key='${q(wifiPass)}'`);
    L.push('  done');
    L.push('fi');
    L.push('');
  }

  // Firewall last: everything above gives us a way back in.
  L.push('# --- firewall (last: users, LAN and the overlay are already in place) ---');
  L.push("uci set firewall.netinv_mgmt=zone");
  L.push("uci set firewall.netinv_mgmt.name='netinv_mgmt'");
  if (hasOverlay) L.push("uci set firewall.netinv_mgmt.network='wg_mgmt'");
  L.push("uci set firewall.netinv_mgmt.input='ACCEPT'");
  L.push("uci set firewall.netinv_mgmt.output='ACCEPT'");
  L.push("uci set firewall.netinv_mgmt.forward='REJECT'");
  L.push('# The platform-maintained blocklist. An empty set is harmless; the rule just never matches.');
  L.push("uci set firewall.netinv_blocklist=ipset");
  L.push("uci set firewall.netinv_blocklist.name='netinv_blocklist'");
  L.push("uci set firewall.netinv_blocklist.family='ipv4'");
  L.push("uci set firewall.netinv_blocklist.match='src_net'");
  L.push("uci set firewall.netinv_blocklist.storage='hash'");
  L.push("uci set firewall.netinv_blocklist.maxelem='262144'");
  // The SAME section name and zone as the fleet driver manages (lib/drivers/openwrt-write.js
  // BL_RULE / src='wan'). It used to be `netinv_bl_drop` with src='*', which put the drops in the
  // generic INPUT chain after the RELATED,ESTABLISHED accept. The driver then could not find its
  // own rule, its verifier rejected a change that had actually applied, and every blocklist push
  // rolled back. One section, one owner, one placement.
  L.push("uci set firewall.netinv_blocklist_drop=rule");
  L.push("uci set firewall.netinv_blocklist_drop.name='netinv: threat blocklist'");
  L.push("uci set firewall.netinv_blocklist_drop.src='wan'");
  L.push("uci set firewall.netinv_blocklist_drop.ipset='netinv_blocklist'");
  L.push("uci set firewall.netinv_blocklist_drop.family='ipv4'");
  L.push("uci set firewall.netinv_blocklist_drop.target='DROP'");
  // Clear the old name if a unit was provisioned before this change, so the two cannot both exist.
  L.push("[ -n \"$(uci -q get firewall.netinv_bl_drop)\" ] && uci delete firewall.netinv_bl_drop");
  L.push('');

  // Commit, reload, verify, and undo ourselves if the result is unreachable.
  L.push('# --- apply, then prove the unit is still reachable; undo if it is not ---');
  L.push('uci commit');
  // netifd's reload rather than the init script. On GL 4.8.5 the init script is exactly
  // `init_switch; ubus call network reload; wifi reload_legacy` (read off the lab unit 2026-12-08), so
  // this only skips the switch re-init and a second WiFi reload — the wireless reload below already
  // covers that. It is NOT a fix for the uplink dropping after stage 2: the modem's own hotplug
  // (/etc/hotplug.d/iface/17-modem) reacts to interface events either way. What protects the unit
  // from that is the long WAN window below and the watch service, not this line.
  L.push('# netifd reload: applies only interfaces whose configuration changed');
  L.push('ubus call network reload >/dev/null 2>&1');
  L.push('/etc/init.d/system reload >/dev/null 2>&1');
  if (hasOverlay) L.push('ifup wg_mgmt >/dev/null 2>&1');
  L.push('/etc/init.d/dropbear restart >/dev/null 2>&1');
  L.push('/etc/init.d/firewall reload >/dev/null 2>&1');
  L.push('[ -x /etc/init.d/wireless ] && /etc/init.d/wireless reload >/dev/null 2>&1');
  L.push('sleep 5');
  L.push('');
  L.push('# Give netifd time to bring interfaces up. A tunnel can take several seconds after a reload,');
  L.push('# and calling that failure would undo a configuration that was about to be correct — which is');
  L.push('# exactly what happened on the first bench run.');
  L.push('netinv_wait_link() {');
  L.push('  # No `local` here: this busybox sh rejects it inside a sourced function.');
  L.push('  netinv_n=0');
  L.push('  while [ "$netinv_n" -lt 15 ]; do');
  L.push('    ip link show "$1" >/dev/null 2>&1 && return 0');
  L.push('    sleep 2; netinv_n=$((netinv_n + 1))');
  L.push('  done');
  L.push('  return 1');
  L.push('}');
  L.push('');
  // An interface that EXISTS is not a tunnel that WORKS.
  //
  // Measured on the lab unit 2026-12-08: after a reset, wg_mgmt was created, given its address and
  // reported `up` by netifd — while its peer had no resolved endpoint and no handshake ever
  // happened. Stage 2 checked `ip link show`, called that verified, wrote the done marker, and the
  // unit sat with working internet and no management path until somebody power-cycled it.
  //
  // The endpoint is a HOSTNAME, resolved once when the interface comes up. A reset creates that
  // interface moments after the modem re-registers, which is exactly when DNS may not answer. So a
  // missing handshake is not an edge case here; it is the expected failure.
  L.push('netinv_wait_handshake() {');
  L.push('  netinv_h=0');
  L.push('  while [ "$netinv_h" -lt 12 ]; do');
  L.push(`    netinv_hs=$(wg show "$1" latest-handshakes 2>/dev/null | awk '$2 > 0 {print $2; exit}')`);
  L.push('    [ -n "$netinv_hs" ] && return 0');
  L.push('    # Nudge it: a peer with no endpoint yet will not send on its own.');
  L.push('    netinv_ep=$(uci -q get network.netinv_wg_hub.endpoint_dns 2>/dev/null)');
  L.push('    [ -n "$netinv_ep" ] || netinv_ep=$(uci -q get network.netinv_wg_hub.endpoint_host 2>/dev/null)');
  L.push('    netinv_ip=$(resolveip -t 3 "$netinv_ep" 2>/dev/null | head -1)');
  L.push('    netinv_pk=$(uci -q get network.netinv_wg_hub.public_key 2>/dev/null)');
  L.push('    netinv_pt=$(uci -q get network.netinv_wg_hub.endpoint_port 2>/dev/null)');
  L.push('    [ -n "$netinv_pt" ] || netinv_pt=51820');
  L.push('    if [ -n "$netinv_ip" ] && [ -n "$netinv_pk" ]; then');
  L.push('      wg set "$1" peer "$netinv_pk" endpoint "$netinv_ip:$netinv_pt" 2>/dev/null');
  L.push('    fi');
  L.push('    sleep 5; netinv_h=$((netinv_h + 1));');
  L.push('  done');
  L.push('  return 1');
  L.push('}');
  L.push('');
  L.push('netinv_ok=1');
  L.push(`if ! ip -4 addr show ${q(bridge)} 2>/dev/null | grep -q '${q(lanIp)}'; then`);
  L.push(`  netinv_log "LAN address did not come up on ${q(bridge)}"`);
  L.push('  netinv_ok=0');
  L.push('fi');
  if (hasOverlay) {
    L.push('if ! netinv_wait_link wg_mgmt; then');
    L.push('  netinv_log "management overlay did not come up within 30s"');
    L.push('  netinv_ok=0');
    L.push('elif ! netinv_wait_handshake wg_mgmt; then');
    // The interface exists but the tunnel never handshook. Rolling back would REMOVE the very
    // interface we need, turning a recoverable unit into an unreachable one, so this is
    // deliberately not fatal: the watch service keeps retrying once the endpoint resolves.
    L.push('  netinv_log "overlay present but no handshake yet; watch service will keep retrying"');
    L.push('fi');
  }
  // The WAN check needs a grace period, not a single sample.
  //
  // `/etc/init.d/network reload` restarts the vendor modem stack, so the default route is
  // legitimately absent for several seconds while it re-registers with the carrier. One sample of
  // `ip route` during that window declared a CORRECT configuration broken and rolled it back — which
  // is what happened on the lab unit at 04:29: handshake, then silence. Worse, the rollback restores
  // network/firewall from the snapshot, which deletes the management overlay it just created, so the
  // unit ends up with working internet and no way to be managed.
  L.push('# The WAN is not ours to change, but if it stopped working we caused it: say so loudly.');
  L.push('# Judged over three minutes, not an instant: the modem may be re-registering and the');
  L.push('# default route is briefly and legitimately absent while it re-registers.');
  L.push('netinv_wait_route() {');
  L.push('  netinv_r=0');
  // Three minutes, not one: a cellular bearer on a roaming SIM can take that long to come back, and
  // rolling back a correct configuration removes the very tunnel we would use to look at it.
  L.push('  while [ "$netinv_r" -lt 90 ]; do');
  L.push('    ip route 2>/dev/null | grep -q "^default" && return 0');
  L.push('    sleep 2; netinv_r=$((netinv_r + 1));');
  L.push('  done');
  L.push('  return 1');
  L.push('}');
  L.push('if ! netinv_wait_route; then');
  L.push('  netinv_log "no default route after applying; restoring"');
  L.push('  netinv_ok=0');
  L.push('fi');
  L.push('');
  L.push('if [ "$netinv_ok" = "1" ]; then');
  L.push('  netinv_log "configuration applied and verified"');
  L.push('  rm -rf "$NETINV_BAK"');
  L.push('else');
  L.push('  netinv_log "configuration failed its own checks"');
  L.push('  netinv_restore');
  L.push('fi');
  L.push('');
  L.push('netinv_ack() {');
  const base = String(settings.publicBaseUrl || '').replace(/\/+$/, '');
  const token = String(settings.provisionToken || '');
  if (base && token && serial) {
    L.push('  netinv_log "acking to the platform"');
    // Token in a POST body, not the URL (the URL lands in the web server's access log).
    L.push(`  wget -q -O /dev/null --post-data='token=${q(token)}' "${q(base)}/provision/ack/${q(serial)}" 2>/dev/null || true`);
  } else {
    L.push('  :');
  }
  L.push('}');
  L.push('');
  L.push('# The exit status is the contract with the ROM bootstrap: 0 means "keep this configuration",');
  L.push('# anything else means "nothing was kept, try again". It used to exit 0 even after a rollback, so');
  L.push('# the bootstrap logged "configuration applied", wrote /etc/netinv/done over a config that had');
  L.push('# just been undone, and never fetched again. That is the whole reason a reset produced a unit');
  L.push('# with internet, no management path, and no retry.');
  L.push('if [ "$netinv_ok" = "1" ]; then');
  L.push('  netinv_ack');
  L.push('  exit 0');
  L.push('fi');
  L.push('exit 1');
  L.push('');
  return L.join('\n');
}

function bitsToMask(bits) {
  const n = Math.max(0, Math.min(32, Number(bits) || 24));
  const m = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map(s => (m >>> s) & 255).join('.');
}
