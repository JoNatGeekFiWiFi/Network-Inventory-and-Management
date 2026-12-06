import { createHash } from 'node:crypto';
// OpenWrt writes beyond Wi-Fi: threat blocklist, DHCP reservations and blocks, reboot, firmware
// upgrade, packages, WireGuard, and batch firewall rules.
//
// The rules from openwrt.js hold here too, and matter more:
//
//   * Configuration changes are STAGED in UCI, then applied with rpcd's confirmed apply. If the
//     change cuts us off, the router rolls itself back within the timeout. Nothing is committed bare.
//   * `uci apply` applies every staged change on the device, not just ours — so a router with
//     half-made edits from LuCI is refused rather than having someone else's work go live with ours.
//   * Everything we create has a name we chose (netinv_…), so it can be found, changed and removed
//     exactly, and a second push updates instead of duplicating.
//   * Every value is validated before it reaches the device. These become root-level calls.
//
// The plan builders are pure (sections in, operations out) and exported for tests; the methods at
// the bottom bolt them onto the driver.

const UCI_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const isUciName = (s) => typeof s === 'string' && UCI_NAME.test(s);
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CIDR4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/([0-9]|[12]\d|3[0-2]))?$/;
const MAC = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : String(v).split(/\s+/).filter(Boolean));

// ---- threat blocklist ----------------------------------------------------------------------------

export const BL_SET = 'netinv_blocklist';
// Large lists cannot travel as one ubus argument (SSH command lines are bounded), so the set is
// loaded by fw3 from a content-addressed file. A new list gets a new file; a rollback returns the
// config to the old path, whose file is still there.
export const BL_DIR = '/etc/netinv';
export const BL_INC = 'netinv_blocklist_load';
const listHash = (ips) => createHash('sha256').update([...ips].sort().join('\n')).digest('hex').slice(0, 16);
export const blocklistScript = (ips) => `${BL_DIR}/load-${listHash(ips)}.sh`;
// fw3 runs this after every start/reload. It fills a temporary set in one ipset restore and swaps it
// in, so the live set is never half-loaded (fw3's own loadfile lost entries on Spark).
export function blocklistLoader(file) {
  return [
    '#!/bin/sh',
    '# netinv: load the threat blocklist into the fw3-created set (atomic swap)',
    `f='${file}'`,
    '[ -r "$f" ] || exit 0',
    `ipset -q destroy ${BL_SET}_tmp`,
    `{ echo 'create ${BL_SET}_tmp hash:net family inet hashsize 4096 maxelem 262144'; sed 's/^/add ${BL_SET}_tmp /' "$f"; } | ipset restore -exist || { ipset -q destroy ${BL_SET}_tmp; exit 1; }`,
    `ipset -exist create ${BL_SET} hash:net family inet maxelem 262144`,
    `ipset swap ${BL_SET}_tmp ${BL_SET}`,
    `ipset -q destroy ${BL_SET}_tmp`,
    '',
  ].join('\n');
}
export const blocklistFile = (ips) => `${BL_DIR}/blocklist-${listHash(ips)}.txt`;
export const BL_RULE = 'netinv_blocklist_drop';

// Conservative fw3 verifier for the WAN-zone drop: prove that every IPv4 INPUT path from a WAN
// device reaches TCP and UDP source-set DROPs before anything that could accept the packet. The
// only things allowed ahead of them are rules bound to non-WAN devices, the loopback accept, the
// RELATED,ESTABLISHED accept (an accepted trade-off: existing connections are not cut), syn_flood,
// and empty custom-rule chains. Anything unrecognised is not evidence.
const stripComment = (l) => l.replace(/ -m comment --comment "(?:[^"\\]|\\.)*"/g, '');
export function activeBlocklist(rules, set, desired, zone = 'wan') {
  const lines = rules.trim().split(/\r?\n/).map(stripComment);
  if (!lines.some(l => /^-P INPUT (ACCEPT|DROP)$/.test(l))) return false;
  if (!desired.length) return !lines.some(l => l.split(/\s+/).includes(BL_SET))
    && !set.trim().split(/\s+/).includes(BL_SET);
  const chain = (name) => lines.filter(l => l.startsWith(`-A ${name} `));
  const empty = (name) => lines.includes(`-N ${name}`) && chain(name).length === 0;
  const zin = `zone_${zone}_input`;
  // The WAN devices are the ones INPUT dispatches to the zone chain.
  const input = chain('INPUT');
  const wanDevs = new Set(input.map(l => new RegExp(`^-A INPUT -i (\\S+) -j ${zin}$`).exec(l)).filter(Boolean).map(m => m[1]));
  if (!wanDevs.size) return false;
  for (const l of input) {
    const dispatch = new RegExp(`^-A INPUT -i (\\S+) -j ${zin}$`).exec(l);
    if (dispatch) continue;
    const dev = /(?:^| )-i (\S+)/.exec(l);
    if (dev) { if (dev[1] === 'lo' || !wanDevs.has(dev[1])) continue; return false; }
    if (/^-A INPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT$/.test(l)) continue;
    if (/^-A INPUT -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -j syn_flood$/.test(l)) continue;
    const jump = /^-A INPUT -j (input_rule)$/.exec(l);
    if (jump && empty(jump[1])) continue;
    return false; // something unbound to a device could accept WAN traffic first
  }
  // syn_flood may only return or drop.
  if (chain('syn_flood').some(l => !/ -j (RETURN|DROP)$/.test(l))) return false;
  const protocols = new Set(['tcp', 'udp']);
  for (const l of chain(zin)) {
    if (l === `-A ${zin} -j input_${zone}_rule` && empty(`input_${zone}_rule`)) continue;
    const m = new RegExp(`^-A ${zin} -p (tcp|udp) -m set --match-set ${BL_SET} src -j DROP$`).exec(l);
    if (!m) return false;
    protocols.delete(m[1]);
    if (!protocols.size) break;
  }
  if (protocols.size) return false;
  const [header, ...adds] = set.trim().split(/\r?\n/);
  if (!/^create netinv_blocklist hash:net family inet(?: (?:hashsize|maxelem|bucketsize) \d+| initval 0x[0-9a-f]+)*$/i.test(header)) return false;
  const entries = new Set();
  for (const line of adds) {
    const [op, name, ip, ...extra] = line.split(/\s+/);
    if (op !== 'add' || name !== BL_SET || !ip || !CIDR4.test(ip) || extra.length) return false;
    entries.add(ip.replace(/\/32$/, ''));
  }
  const want = new Set(desired.map(ip => ip.replace(/\/32$/, '')));
  return entries.size === want.size && [...want].every(ip => entries.has(ip));
}

// How long to wait for the firewall to load an applied blocklist. procd runs `fw3 reload` from a
// config.change trigger after PROCD_RELOAD_DELAY (1s by default), and a reload with includes can
// take several seconds on small routers, so one check two seconds after apply can see the old rules
// while the new set already exists. Exported so tests can shorten it.
// reloadAfterMs: GL.iNet fw3 (seen on Spark) sometimes creates the set but skips the DROP on the
// triggered reload; a second reload, with the set now present, loads it. One retry only.
export const BLOCKLIST_VERIFY = { windowMs: 25000, stepMs: 2000, reloadAfterMs: 8000 };

/** True when procd will reload the firewall after a firewall config change (and on rollback). */
export function hasFirewallReloadTrigger(serviceList) {
  const triggers = serviceList?.firewall?.triggers;
  if (!Array.isArray(triggers)) return false;
  return triggers.some(t => Array.isArray(t) && t[0] === 'config.change' &&
    JSON.stringify(t).includes('"package","firewall"') && /"run_script","\/etc\/init\.d\/firewall","(reload|restart)"/.test(JSON.stringify(t)));
}

/**
 * Operations to make the router's blocklist equal `ips`. Nothing when it already is; removal of
 * both sections when the list is empty (an empty set with a rule pointing at it helps nobody).
 */
export function blocklistPlan(firewall, ips, { loader = null } = {}) {
  const want = [...new Set((ips || []).filter(ip => CIDR4.test(ip)))].sort();
  const curSet = firewall && firewall[BL_SET];
  const inc = firewall && firewall[BL_INC];
  const rule = firewall && firewall[BL_RULE];
  if (!want.length) {
    const ops = [];
    if (curSet) ops.push({ op: 'delete', config: 'firewall', section: BL_SET });
    if (rule) ops.push({ op: 'delete', config: 'firewall', section: BL_RULE });
    if (inc) ops.push({ op: 'delete', config: 'firewall', section: BL_INC });
    return ops;
  }
  const ops = [];
  if (loader) {
    // Empty fw3 set (filled by the include) plus the include pointing at this list's loader.
    const setOk = curSet && !asList(curSet.entry).length && !curSet.loadfile && curSet.storage === 'hash';
    if (!setOk) {
      if (curSet) ops.push({ op: 'delete', config: 'firewall', section: BL_SET });
      ops.push({ op: 'add', config: 'firewall', type: 'ipset', name: BL_SET,
        values: { name: BL_SET, family: 'ipv4', match: ['src_net'], storage: 'hash', maxelem: '262144' } });
    }
    if (!inc) ops.push({ op: 'add', config: 'firewall', type: 'include', name: BL_INC,
      values: { type: 'script', path: loader, family: 'ipv4', reload: '1' } });
    else if (inc.path !== loader || inc.type !== 'script' || String(inc.reload) !== '1')
      ops.push({ op: 'set', config: 'firewall', section: BL_INC, values: { type: 'script', path: loader, family: 'ipv4', reload: '1' } });
  } else {
    const cur = curSet ? asList(curSet.entry).sort() : null;
    if (!cur || cur.join() !== want.join()) {
      if (curSet) ops.push({ op: 'delete', config: 'firewall', section: BL_SET });
      ops.push({ op: 'add', config: 'firewall', type: 'ipset', name: BL_SET,
        values: { name: BL_SET, family: 'ipv4', match: ['src_net'], entry: want } });
    }
  }
  // WAN zone, so fw3 puts the drops in zone_wan_input; first rule section, so they precede the
  // zone's own Allow-* rules.
  //
  // A second rule pointing at the same set is not a belt-and-braces duplicate, it is a conflict: fw3
  // emits BOTH, and whichever sits first wins. The stage-2 generator used to write `netinv_bl_drop`
  // with `src='*'`, which lands the drops in the generic INPUT chain after the
  // `RELATED,ESTABLISHED` accept — so the driver's own WAN-zone rule was not the one in force, the
  // verifier rejected a change that had in fact applied, and the push rolled back. Found on the
  // lab unit. Any such section is removed here, whatever it was called.
  const dupes = Object.entries(firewall || {})
    .filter(([n, v]) => n !== BL_RULE && v && v['.type'] === 'rule' && v.ipset === BL_SET && v.target === 'DROP')
    .map(([n]) => n);
  for (const d of dupes) ops.push({ op: 'delete', config: 'firewall', section: d });
  if (!rule) ops.push({ op: 'add', config: 'firewall', type: 'rule', name: BL_RULE,
    values: { name: 'netinv: threat blocklist', src: 'wan', ipset: BL_SET, family: 'ipv4', target: 'DROP' } });
  else if (rule.src !== 'wan') ops.push({ op: 'set', config: 'firewall', section: BL_RULE, values: { src: 'wan' } });
  const order = Object.entries(firewall || {}).filter(([n]) => n !== BL_RULE && !dupes.includes(n))
    .sort((a, b) => (a[1]['.index'] ?? 0) - (b[1]['.index'] ?? 0));
  const firstRule = order.findIndex(([, v]) => v['.type'] === 'rule');
  const ruleIdx = rule ? Object.entries(firewall).filter(([n, v]) => v['.type'] === 'rule' && (v['.index'] ?? 0) < (rule['.index'] ?? 0)).length : 1;
  if (firstRule >= 0 && (!rule || ruleIdx > 0)) {
    const names = order.map(([n]) => n).filter(n => n !== BL_SET);
    const at = names.indexOf(order[firstRule][0]);
    names.splice(at, 0, BL_RULE);
    ops.push({ op: 'order', config: 'firewall', sections: names });
  }
  return ops;
}

// ---- DHCP ----------------------------------------------------------------------------------------

const macKey = (m) => String(m || '').toUpperCase();

/** The `config host` section for this MAC, whoever created it (LuCI names them cfgXXXX). */
export function findHost(dhcp, mac) {
  for (const [name, s] of Object.entries(dhcp || {})) {
    if (s['.type'] !== 'host') continue;
    if (asList(s.mac).some(m => macKey(m) === macKey(mac))) return { name, section: s };
  }
  return null;
}

/**
 * Mark leases with what the DHCP config says about them: reserved (static), blocked. Blocked hosts
 * with no current lease are listed too, so they can be unblocked from the same table.
 */
export function annotateLeases(leases, dhcp) {
  const out = leases.map(l => {
    const h = findHost(dhcp, l.mac);
    if (!h) return l;
    const blocked = h.section.ip === 'ignore';
    return { ...l, dynamic: false, blocked, comment: blocked ? 'blocked' : 'reserved' };
  });
  for (const [name, s] of Object.entries(dhcp || {})) {
    if (s['.type'] !== 'host' || s.ip !== 'ignore') continue;
    for (const m of asList(s.mac)) if (!out.some(l => macKey(l.mac) === macKey(m))) {
      out.push({ id: macKey(m), address: s.netinv_ip || '', mac: macKey(m), host: s.name || '', server: 'dnsmasq', status: 'blocked',
        dynamic: false, expires: '', blocked: true, disabled: false, lastSeen: '', comment: 'blocked (no lease)' });
    }
  }
  return out;
}

/**
 * One DHCP action as UCI operations.
 *
 *   make-static — reserve this address for this MAC
 *   block       — dnsmasq ignores the MAC (`ip 'ignore'`); the address it had is remembered
 *   unblock     — put the reservation back, or remove the block entirely if there was none
 *   remove      — delete the reservation (a dynamic lease simply expires; there is nothing to delete)
 */
export function dhcpPlan(dhcp, { mac, ip, host, action }) {
  if (!MAC.test(String(mac || ''))) return { error: 'A valid MAC address is required' };
  if (ip && !IPV4.test(ip)) return { error: 'Invalid IP address' };
  const name = String(host || '').replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  const found = findHost(dhcp, mac);
  const ours = 'netinv_h_' + macKey(mac).replace(/:/g, '').toLowerCase();
  switch (action) {
    case 'make-static': {
      if (!ip) return { error: 'The lease has no address to reserve' };
      if (found) return { ops: [{ op: 'set', config: 'dhcp', section: found.name, values: { ip, ...(name ? { name } : {}) } }] };
      return { ops: [{ op: 'add', config: 'dhcp', type: 'host', name: ours, values: { mac: macKey(mac), ip, ...(name ? { name } : {}) } }] };
    }
    case 'block': case 'disable': {
      if (found && found.section.ip === 'ignore') return { ops: [] };
      if (found) return { ops: [{ op: 'set', config: 'dhcp', section: found.name, values: { ip: 'ignore', ...(found.section.ip ? { netinv_ip: found.section.ip } : {}) } }] };
      return { ops: [{ op: 'add', config: 'dhcp', type: 'host', name: ours, values: { mac: macKey(mac), ip: 'ignore', netinv_block: '1', ...(ip ? { netinv_ip: ip } : {}), ...(name ? { name } : {}) } }] };
    }
    case 'unblock': case 'enable': {
      if (!found || found.section.ip !== 'ignore') return { ops: [] };
      if (found.section.netinv_block === '1') return { ops: [{ op: 'delete', config: 'dhcp', section: found.name }] };
      if (found.section.netinv_ip) return { ops: [{ op: 'set', config: 'dhcp', section: found.name, values: { ip: found.section.netinv_ip } }] };
      return { ops: [{ op: 'delete', config: 'dhcp', section: found.name }] };
    }
    case 'remove': {
      if (!found) return { error: 'This is a dynamic lease — it expires on its own. Only reservations can be removed.' };
      return { ops: [{ op: 'delete', config: 'dhcp', section: found.name }] };
    }
    default: return { error: 'Unknown action' };
  }
}

// ---- WireGuard -----------------------------------------------------------------------------------

export const WG_IFACE = 'wg_mgmt';
export const WG_PEER = 'netinv_wg_hub';
export const WG_ZONE = 'netinv_mgmt';

/**
 * The management tunnel as UCI: an interface, the hub as its one peer, and a firewall zone that lets
 * us in over it (input accepted) but routes nothing through it (forward rejected).
 */
export function wireguardPlan({ network, firewall }, { privateKey, address, prefix, serverPub, endpointHost, endpointPort, allowed }) {
  if (!/^[A-Za-z0-9+/]{42,43}=?$/.test(String(privateKey || ''))) return { error: 'Missing or malformed WireGuard private key' };
  if (!/^[A-Za-z0-9+/]{42,43}=?$/.test(String(serverPub || ''))) return { error: 'The hub public key is not set' };
  if (!IPV4.test(String(address || ''))) return { error: 'Missing management address' };
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(String(endpointHost || ''))) return { error: 'The hub endpoint host is not valid' };
  const allowedList = asList(allowed).filter(a => CIDR4.test(a));
  if (!allowedList.length) return { error: 'No allowed network for the tunnel' };
  const ops = [];
  const iface = { proto: 'wireguard', private_key: privateKey, addresses: [`${address}/${Number(prefix) || 24}`] };
  if (network && network[WG_IFACE]) ops.push({ op: 'set', config: 'network', section: WG_IFACE, values: iface });
  else ops.push({ op: 'add', config: 'network', type: 'interface', name: WG_IFACE, values: iface });
  const peer = { description: 'netinv hub', public_key: serverPub, endpoint_host: endpointHost, endpoint_port: String(endpointPort || 51820),
    // route_allowed_ips OFF: the allowed range can overlap the ZeroTier network we may be managing
    // this router through right now, and routing it into a tunnel that is not up yet would cut us
    // off. The tunnel subnet is reachable through the interface address alone. (Matches RouterOS,
    // where allowed-address never adds routes.)
    persistent_keepalive: '25', route_allowed_ips: '0', allowed_ips: allowedList };
  if (network && network[WG_PEER]) ops.push({ op: 'set', config: 'network', section: WG_PEER, values: peer });
  else ops.push({ op: 'add', config: 'network', type: 'wireguard_' + WG_IFACE, name: WG_PEER, values: peer });
  const zoned = Object.values(firewall || {}).some(z => z['.type'] === 'zone' && asList(z.network).includes(WG_IFACE));
  if (!zoned) ops.push({ op: 'add', config: 'firewall', type: 'zone', name: WG_ZONE,
    values: { name: 'netinv_mgmt', network: [WG_IFACE], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' } });
  return { ops };
}

// ---- packages ------------------------------------------------------------------------------------

/** Removing any of these could take the router, or our access to it, down with it. */
export const PROTECTED_PACKAGES = new Set([
  'base-files', 'busybox', 'libc', 'kernel', 'opkg', 'procd', 'ubus', 'ubusd', 'rpcd', 'uci', 'netifd', 'fstools',
  'dropbear', 'openssh-server', 'uhttpd', 'firewall', 'firewall4', 'nftables', 'dnsmasq', 'dnsmasq-full', 'odhcpd',
  'zerotier', 'wireguard-tools', 'kmod-wireguard', 'luci-proto-wireguard', 'iwinfo', 'rpcd-mod-file', 'rpcd-mod-iwinfo'
]);
export const validPackageName = (n) => /^[a-z0-9][a-z0-9+._-]{0,80}$/i.test(String(n || ''));

// ---- batch firewall rule -------------------------------------------------------------------------

/** The Batch page's "add firewall rule" in UCI terms. */
export function firewallRuleFromBatch(p, n = Date.now()) {
  const target = { accept: 'ACCEPT', drop: 'DROP', reject: 'REJECT' }[String(p.action || '').toLowerCase()];
  if (!target) return { error: 'OpenWrt rules can accept, drop or reject' };
  const chain = String(p.chain || '').toLowerCase();
  if (!['input', 'forward'].includes(chain)) return { error: 'OpenWrt rules apply to input or forward' };
  const v = { name: String(p.comment || 'netinv batch').slice(0, 60), src: 'wan', target };
  if (chain === 'forward') v.dest = 'lan';
  if (p.protocol && p.protocol !== 'any') { if (!/^(tcp|udp|icmp)$/.test(p.protocol)) return { error: 'Protocol must be tcp, udp or icmp' }; v.proto = p.protocol; }
  if (p.dst_port) { if (!/^\d{1,5}(-\d{1,5})?$/.test(String(p.dst_port))) return { error: 'Invalid port' }; v.dest_port = String(p.dst_port); }
  if (p.src_address) { if (!CIDR4.test(p.src_address)) return { error: 'Invalid source address' }; v.src_ip = p.src_address; }
  if (p.dst_address) { if (!CIDR4.test(p.dst_address)) return { error: 'Invalid destination address' }; v.dest_ip = p.dst_address; }
  return { op: { op: 'add', config: 'firewall', type: 'rule', name: 'netinv_batch_' + String(n).slice(-10), values: v } };
}

// ---- the driver methods --------------------------------------------------------------------------

export function extendWrites(driver, transport, openWriteSession) {
  /**
   * Stage a list of operations and apply them with rollback. Refuses if other edits are pending.
   *
   * Staging and applying go through a DEDICATED PRIVILEGED SESSION, not the read transport. Found
   * on real hardware (KAT-K500A, 2026-12-05): the read session has no write ACL, so rpcd answered
   * `Invalid argument` to `uci apply` — and because a staged delta outlives the failed apply, the
   * change could still be committed by a later one. The caller was told it failed while the router
   * was silently being reconfigured. `pushBlocklist` already did this correctly; this path did not.
   */
  async function stageApply(ops, opts = {}) {
    if (openWriteSession) {
      const session = await openWriteSession();
      if (!session.ok) return session;
      return session.driver.stageApply(ops, opts);
    }
    return stageApplyInSession(ops, opts);
  }

  async function stageApplyInSession(ops, { timeoutSeconds = 45, verify = null } = {}) {
    if (!ops.length) return { ok: true, unchanged: true };
    const check = await transport.call('uci', 'changes');
    const changes = check.data?.changes;
    if (!check.ok || !changes || typeof changes !== 'object' || Array.isArray(changes))
      return { ok: false, error: 'Could not verify a clean rpcd session' };
    const pending = Object.keys(changes);
    if (pending.length) return { ok: false, error: `The router has ${pending.length} configuration package(s) with unsaved changes. Apply or revert them there first.` };
    const touched = new Set();
    for (const o of ops) {
      touched.add(o.config);
      let r;
      if (o.op === 'add') r = await driver.uciAdd(o.config, o.type, o.name, o.values);
      else if (o.op === 'set') r = await driver.uciSet(o.config, o.section, o.values);
      else if (o.op === 'delete') r = await driver.uciDelete(o.config, o.section, o.option || null);
      else if (o.op === 'order') r = await transport.call('uci', 'order', { config: o.config, sections: o.sections });
      if (!r || !r.ok) {
        for (const c of touched) await driver.uciRevert(c);
        return { ok: false, error: `Could not stage the change (${(r && r.error) || 'unknown error'})` };
      }
    }
    const applied = await driver.applyConfirmed({ timeoutSeconds, verify });
    // A failed apply must not leave a staged delta behind. Left in place it is committed by the
    // next successful apply, which is how a caller that was told "failed" ends up with the change
    // on the router anyway. Discard it, and say plainly what state the router is in.
    if (!applied.ok) {
      for (const c of touched) { try { await driver.uciRevert(c); } catch {} }
      return { ...applied, discarded: true,
        error: (applied.error || 'The change did not apply') + ' The staged change was discarded, so the router is unchanged.' };
    }
    return applied;
  }

  const shell = async (argv, opts) => {
    if (!transport.run) throw Object.assign(new Error('This needs shell access (SSH) to the router'), { http: 400 });
    return transport.run(argv, opts);
  };

  return Object.assign(driver, {
    stageApply,

    /** A shell command on the router (SSH). Resolves { ok, data, error }; never throws. */
    run: (argv, opts) => (transport.run ? transport.run(argv, opts) : Promise.resolve({ ok: false, data: '', error: 'no shell on this transport' })),

    /** `ubus call system info`, raw: uptime, load, memory, and on newer builds root/tmp storage. */
    async systemInfo() {
      const r = await transport.call('system', 'info');
      if (!r.ok) throw Object.assign(new Error(r.error || 'system info refused'), { http: 502 });
      return r.data || {};
    },

    async pushBlocklist(ips) {
      if (openWriteSession) {
        const session = await openWriteSession();
        if (!session.ok) return session;
        return session.driver.pushBlocklist(ips);
      }
      const fw = await driver.uciGetAll('firewall');
      if (!fw.ok) return { ok: false, error: 'Could not read the firewall: ' + fw.error };
      if (!Array.isArray(ips) || ips.some(ip => typeof ip !== 'string' || !CIDR4.test(ip)))
        return { ok: false, error: 'Invalid IPv4 blocklist' };
      const want = [...new Set(ips)].sort();
      const loadfile = want.length ? blocklistFile(want) : null;
      const loader = want.length ? blocklistScript(want) : null;
      const ops = blocklistPlan(fw.values, ips, { loader });
      const inspect = async (command, params) => {
        if (transport.run) {
          const r = await transport.run([command, ...params]);
          if (!r.ok || typeof r.data !== 'string') throw new Error('Cannot inspect running ' + command);
          return r.data;
        }
        const res = await transport.call('file', 'exec', { command, params });
        if (!res.ok || res.data?.code !== 0 || typeof res.data.stdout !== 'string')
          throw new Error('Cannot inspect running ' + command);
        return res.data.stdout;
      };
      const checkOnce = async () => {
        const rules = await inspect('iptables', ['-S']);
        const set = await inspect('ipset', ips.length ? ['save', BL_SET] : ['list', '-n']);
        return activeBlocklist(rules, set, ips);
      };
      // Poll the running state for a bounded time: fw3 reload is asynchronous to `uci apply`.
      const reloadFirewall = async () => {
        if (transport.run) return (await transport.run(['/etc/init.d/firewall', 'reload'], { timeoutMs: 15000 })).ok;
        const res = await transport.call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] });
        return res.ok && res.data?.code === 0;
      };
      const verify = async () => {
        const start = Date.now(), deadline = start + BLOCKLIST_VERIFY.windowMs;
        let reloaded = false;
        for (;;) {
          if (await checkOnce()) return true;
          if (!reloaded && Date.now() - start >= BLOCKLIST_VERIFY.reloadAfterMs) {
            reloaded = true;
            await reloadFirewall();   // result is judged by the next check, not the exit code
            continue;
          }
          if (Date.now() + BLOCKLIST_VERIFY.stepMs > deadline) break;
          await new Promise(r => setTimeout(r, BLOCKLIST_VERIFY.stepMs));
        }
        throw new Error('Running INPUT rules or set membership do not prove the requested blocklist ' +
          `after ${Math.round(BLOCKLIST_VERIFY.windowMs / 1000)}s and one firewall reload retry`);
      };
      if (!ops.length) {
        try { if (!(await checkOnce())) throw new Error('Running INPUT rules or set membership do not prove the requested blocklist'); }
        catch (e) { return { ok: false, stage: 'verify', error: e.message }; }
        return { ok: true, unchanged: true, total: ips.length, changed: false };
      }
      // Read-only preflight. Each of these makes fw3 reload produce the set but silently skip the
      // DROP rule (or never reload at all, so the rollback would not unload it either).
      const svc = await transport.call('service', 'list', { name: 'firewall', verbose: true });
      if (!svc.ok || !hasFirewallReloadTrigger(svc.data))
        return { ok: false, stage: 'preflight', error: 'The firewall service has no verifiable config reload trigger; a staged blocklist would not load and a rollback would not unload it' };
      if (ips.length) {
        try {
          await inspect('ipset', ['list', '-n']);
        } catch { return { ok: false, stage: 'preflight', error: 'ipset is not usable on this router (install ipset and kmod-ipt-ipset)' }; }
        try { await inspect('iptables', ['-m', 'set', '--help']); }
        catch { return { ok: false, stage: 'preflight', error: 'iptables has no set match on this router (install kmod-ipt-ipset / the xt_set extension); fw3 would skip the DROP rule' }; }
      }
      if (loadfile) {
        const files = [[loadfile, want.join('\n') + '\n'], [loader, blocklistLoader(loadfile)]];
        try {
          for (const [path, body] of files) {
            if (transport.run) {
              const w = await transport.run(['sh', '-c', 'mkdir -p "$1" && cat > "$2.tmp" && chmod 755 "$2.tmp" && mv "$2.tmp" "$2"', 'sh', BL_DIR, path], { stdin: Buffer.from(body), timeoutMs: 30000 });
              if (!w.ok) throw new Error(w.error || 'write failed');
            } else {
              await transport.call('file', 'exec', { command: 'mkdir', params: ['-p', BL_DIR] });
              const w = await transport.call('file', 'write', { path, data: body, mode: 493 });
              if (!w.ok) throw new Error(w.error || 'write failed');
            }
            const sum = await inspect('sha256sum', [path]);
            if (sum.split(/\s+/)[0] !== createHash('sha256').update(body).digest('hex')) throw new Error('checksum mismatch on ' + path);
          }
        } catch (e) { return { ok: false, stage: 'preflight', error: 'Could not write the blocklist files on the router (' + e.message + ')' }; }
      }
      const r = await stageApply(ops, { verify });
      // Keep only the file the confirmed config uses. After a rollback, keep everything.
      if (r.ok && loadfile && transport.run)
        await transport.run(['sh', '-c', 'for f in "$1"/blocklist-*.txt "$1"/load-*.sh; do [ "$f" = "$2" ] || [ "$f" = "$3" ] || rm -f "$f"; done', 'sh', BL_DIR, loadfile, loader]).catch(() => {});
      return { ...r, total: (ips || []).length, changed: ops.length > 0 };
    },

    async dhcpLeasesAnnotated() {
      const leases = await driver.dhcpLeases();
      const dhcp = await driver.uciGetAll('dhcp');
      return dhcp.ok ? annotateLeases(leases, dhcp.values) : leases;
    },

    async dhcpAction({ mac, ip, host, action }) {
      const dhcp = await driver.uciGetAll('dhcp');
      if (!dhcp.ok) return { ok: false, error: 'Could not read the DHCP settings: ' + dhcp.error };
      const plan = dhcpPlan(dhcp.values, { mac, ip, host, action });
      if (plan.error) return { ok: false, error: plan.error };
      return stageApply(plan.ops);
    },

    async reboot() {
      const r = await transport.call('system', 'reboot');
      // The router may drop the connection as it goes down; that is success, not failure.
      if (r.ok || r.unreachable) return { ok: true };
      return { ok: false, error: r.error };
    },

    /**
     * Upgrade the firmware from an image we hold.
     *
     * The image goes to /tmp (RAM), the router is asked whether it will accept it, and only a clean
     * answer starts the flash. keep=true keeps the configuration — the default, and the only safe
     * choice for a router we reach over a tunnel that lives in that configuration.
     */
    async sysupgrade(image, { keep = true, force = false } = {}) {
      if (!Buffer.isBuffer(image) || image.length < 1024 * 1024) return { ok: false, stage: 'upload', error: 'That does not look like a firmware image (under 1 MB)' };
      const path = '/tmp/firmware.bin';
      const up = await shell(['dd', 'of=' + path, 'bs=65536'], { stdin: image, timeoutMs: 180000 });
      if (!up.ok && !/records? in/.test(up.error || '')) return { ok: false, stage: 'upload', error: up.error || 'upload failed' };
      const size = await shell(['wc', '-c', path]);
      const got = parseInt(String(size.data || '').trim(), 10);
      if (got !== image.length) return { ok: false, stage: 'upload', error: `Only ${got || 0} of ${image.length} bytes arrived` };
      const v = await driver.validateFirmwareImage(path);
      const tests = (v && v.tests) || {};
      const valid = v.ok && v.valid !== false && Object.values(tests).every(Boolean);
      if (!valid && !(force && v.ok && v.forceable)) {
        await shell(['rm', '-f', path]);
        const failed = Object.entries(tests).filter(([, t]) => !t).map(([k]) => k);
        return { ok: false, stage: 'validate', error: `The router rejected the image${failed.length ? ` (${failed.join(', ')})` : v.error ? ` (${v.error})` : ''} — nothing was flashed.`, tests };
      }
      const start = await transport.call('rpc-sys', 'upgrade_start', { keep: !!keep });
      if (start.ok || start.unreachable) return { ok: true, stage: 'flashing', keep: !!keep, tests };
      // No rpc-sys (a stripped build): the shell command does the same job. It detaches, so the
      // connection dropping afterwards is expected.
      const sh = await shell(['sysupgrade', ...(keep ? [] : ['-n']), path], { timeoutMs: 15000 }).catch(e => ({ ok: false, error: e.message }));
      if (sh.ok || /closed|No response/i.test(sh.error || '')) return { ok: true, stage: 'flashing', keep: !!keep, tests };
      return { ok: false, stage: 'start', error: sh.error || start.error };
    },

    async packageAction(action, name) {
      if (action === 'update') {
        const r = await shell(['opkg', 'update'], { timeoutMs: 120000 });
        return r.ok ? { ok: true, output: r.data.slice(-400) } : { ok: false, error: r.error };
      }
      if (!validPackageName(name)) return { ok: false, error: 'That is not a valid package name' };
      if (action === 'install') {
        const r = await shell(['opkg', 'install', name], { timeoutMs: 180000 });
        return r.ok ? { ok: true, output: r.data.slice(-400) } : { ok: false, error: (r.error || '').slice(0, 300) || 'install failed (try "Update lists" first)' };
      }
      if (action === 'remove') {
        if (PROTECTED_PACKAGES.has(name)) return { ok: false, error: `${name} is part of the router's core or of how we reach it — it will not be removed from here.` };
        const r = await shell(['opkg', 'remove', name], { timeoutMs: 120000 });
        return r.ok ? { ok: true, output: r.data.slice(-400) } : { ok: false, error: (r.error || '').slice(0, 300) };
      }
      return { ok: false, error: 'Unknown package action' };
    },

    async pushWireguard(cfg) {
      // The protocol handler must exist, or netifd accepts the config and silently does nothing.
      const handlers = await transport.call('network', 'get_proto_handlers');
      if (handlers.ok && handlers.data && !('wireguard' in handlers.data)) return { ok: false, error: 'WireGuard is not installed on this router (install kmod-wireguard, wireguard-tools and luci-proto-wireguard)' };
      const network = await driver.uciGetAll('network'), firewall = await driver.uciGetAll('firewall');
      if (!network.ok || !firewall.ok) return { ok: false, error: 'Could not read the network/firewall config' };
      const plan = wireguardPlan({ network: network.values, firewall: firewall.values }, cfg);
      if (plan.error) return { ok: false, error: plan.error };
      return stageApply(plan.ops, { timeoutSeconds: 90 });
    },

    async addFirewallRule(params) {
      const r = firewallRuleFromBatch(params);
      if (r.error) return { ok: false, error: r.error };
      return stageApply([r.op]);
    }
  });
}
