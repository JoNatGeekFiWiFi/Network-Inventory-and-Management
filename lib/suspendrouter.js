// Suspending a customer ON THEIR ROUTER: what gets added, and how it is taken off again.
//
// The same idea on both platforms:
//
//   1. Traffic from the customer's LAN to the internet is rejected — except DNS, and a short
//      "walled garden" of hosts they need to pay: our own site and the card processor (Stripe).
//   2. Plain HTTP (port 80) from the LAN is redirected to this server's CAPTIVE port, over the
//      management overlay (WireGuard or ZeroTier), and masqueraded as the router's own management
//      address on the way. That is the trick that makes the page personal: the server sees the
//      request arrive FROM a router it knows, so it knows exactly which customer is asking and can
//      send them straight to their own bill — no login, no guessing by public IP (which on CGNAT
//      or LTE failover can be shared with strangers).
//      Phones and laptops probe plain-HTTP URLs to detect captive portals, so they pop the
//      "sign in to network" sheet by themselves.
//   3. HTTPS to anywhere outside the garden is simply refused. It cannot be redirected without a
//      certificate warning, which teaches people to click through warnings.
//
// Only the FORWARD path is touched. The router's own traffic — its DNS, its own WireGuard/ZeroTier
// tunnel, and our management connection to it — goes through the input/output chains and is never
// affected, so a suspension cannot lock us out of the router.
//
// Management that passes THROUGH the router is left alone too (managementExemptions):
//   - our own equipment behind it (access points, switches with their own WireGuard or ZeroTier
//     tunnel), matched by its inventory MAC: all of its traffic, including DNS, gets through;
//   - the WireGuard hub's public address, so a WireGuard tunnel works even without a MAC on file;
//   - the management network: on RouterOS the reject steps aside for it (replies to staff and
//     platform sessions get through) without accepting it, so the router's own rules still decide
//     and a customer gains no new way in. fw4 on OpenWrt already passes replies; a router whose
//     overlay sits in its LAN zone is refused instead.
// The customer keeps DNS (UDP and TCP, IPv4 and IPv6). Clearing open connections touches only the
// customer's: from the router's LAN subnets, not our equipment, neither end on the management network.
//
// Everything we add carries one tag (RouterOS comment / OpenWrt section prefix), and lifting the
// suspension removes exactly those items and nothing else.
import { isIP } from 'node:net';
import { parseCidr, inRange } from './ipam.js';
import { normalizeMac } from './normalize.js';

export const TAG = 'netinv-suspend';
export const GARDEN_LIST = 'netinv-garden';
export const MGMT_LIST = 'netinv-mgmt';
const isMac = (m) => (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m || '') ? m : null);

/** Hosts a suspended customer can still reach. Editable in Settings; these are the defaults. */
export const DEFAULT_GARDEN = [
  'checkout.stripe.com', 'js.stripe.com', 'api.stripe.com', 'm.stripe.network', 'm.stripe.com',
  'q.stripe.com', 'r.stripe.com', 'b.stripecdn.com', 'hooks.stripe.com', 'pay.stripe.com'
];

/** The garden: our own host first, then the configured list, de-duplicated, hostnames or IPs only. */
export function gardenHosts(publicBaseUrl, configured) {
  const list = [];
  try { if (publicBaseUrl) list.push(new URL(publicBaseUrl).hostname); } catch {}
  const extra = Array.isArray(configured) ? configured : String(configured || '').split(/[\s,]+/);
  for (const h of (extra.length && extra.some(Boolean) ? extra : DEFAULT_GARDEN)) {
    const v = String(h || '').trim().toLowerCase();
    if (v && (isIP(v) || /^[a-z0-9.-]+\.[a-z]{2,}$/.test(v))) list.push(v);
  }
  return [...new Set(list)];
}

/**
 * Which of this server's addresses a router should send captive traffic to: the one on the same
 * overlay subnet as the router's management address. `ifaces` is os.networkInterfaces().
 */
export function captiveIpFor(mgmtAddress, ifaces, fallback = null) {
  for (const list of Object.values(ifaces || {})) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (!a.cidr || a.internal) continue;
      try { if (parseCidr(a.cidr) && inRange(a.cidr, mgmtAddress)) return a.address; } catch {}
    }
  }
  return fallback;
}

/** The WireGuard hub's public address(es) from the `wg_endpoint` setting ("host:port"). */
export async function hubEndpointIps(wgEndpoint, resolve4) {
  const host = String(wgEndpoint || '').trim().replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/^([^:]+):\d+$/, '$1');
  if (!host) return [];
  if (isIP(host)) return [host];
  try { return await resolve4(host); } catch { return []; }
}

/**
 * Build what a suspension must leave alone for one router, from inventory and settings.
 *
 *   router       the router being suspended ({ id, mgmt_address })
 *   siteDevices  every device assigned to the router's site
 *   settings     { wg_supernet, wg_subnet, mgmt_overlay_cidr }
 *   endpointIps  the WireGuard hub's public address(es), already resolved from wg_endpoint
 *
 * Equipment is exempted by MAC: deployed, not archived, not this router, and not anything that
 * routes — a router or a radio with a WAN port carries the customer's traffic under its own MAC, so
 * exempting it would lift the suspension for everyone behind it. Those, and managed equipment with
 * no MAC on file, come back as warnings so the suspension status names them.
 */
export function managementExemptions({ router, siteDevices = [], settings = {}, endpointIps = [] }) {
  const slash16 = (ip) => { const m = String(ip || '').match(/^(\d+)\.(\d+)\.\d+\.\d+$/); return m ? `${m[1]}.${m[2]}.0.0/16` : ''; };
  const networks = [settings.wg_supernet || settings.wg_subnet, String(settings.mgmt_overlay_cidr || '').trim() || slash16(router && router.mgmt_address)]
    .filter(c => c && parseCidr(c));
  const routes = (d) => {
    let roles = {}; try { roles = JSON.parse(d.iface_roles_json || '{}') || {}; } catch {}
    return Object.values(roles).some(r => r === 'WAN1' || r === 'WAN2') || /router/i.test(d.device_type || '');
  };
  const equipmentMacs = [], warnings = [];
  for (const d of siteDevices) {
    if (router && d.id === router.id) continue;
    if (d.archived_at || d.status !== 'Deployed') continue;
    if (routes(d)) {
      if (d.mgmt_address) warnings.push(`${d.name} routes for this site, so it is not exempt — a ZeroTier tunnel on it will drop while suspended`);
      continue;
    }
    const mac = isMac(normalizeMac(d.mac));
    if (mac) equipmentMacs.push(mac);
    else if (d.mgmt_address) warnings.push(`${d.name} has no MAC in inventory, so it is not exempt — ${/wireguard/i.test(d.mgmt_overlay || '') ? 'its WireGuard tunnel still reaches the hub, other traffic is cut' : 'its management tunnel will drop while suspended'}`);
  }
  return { networks: [...new Set(networks)], endpoints: [...new Set(endpointIps.filter(ip => isIP(ip)))], equipmentMacs: [...new Set(equipmentMacs)], warnings };
}

// ---- RouterOS ------------------------------------------------------------------------------------

/**
 * What a suspension must leave alone — built from inventory and settings by managementExemptions():
 *   networks       management overlay ranges and this server's address on them
 *   endpoints      the WireGuard hub's public address(es), which tunnels behind the router dial out to
 *   equipmentMacs  our own equipment behind the router (access points, switches)
 */
const managementAddresses = (management) =>
  [...((management && management.networks) || []), ...((management && management.endpoints) || [])].filter(Boolean);

/** Inventory MACs in the one form RouterOS and OpenWrt both accept; anything that is not a MAC is dropped. */
export const equipmentMacs = (management) =>
  [...new Set(((management && management.equipmentMacs) || []).map(m => isMac(normalizeMac(m))).filter(Boolean))];

export function routerosPlan({ captiveIp, captivePort, garden, management = {} }) {
  const lan = { 'in-interface-list': 'LAN' };
  // Our own equipment behind the router (access points, switches) runs its own WireGuard or ZeroTier
  // tunnel out through the customer's line. Its traffic is ours, not the customer's: let all of it by.
  const equipment = equipmentMacs(management).map(mac => ({ chain: 'forward', ...lan, 'src-mac-address': mac, action: 'accept', comment: TAG }));
  // The management network (overlay ranges, this server, the WireGuard hub's public address). The
  // reject below steps aside for it rather than accepting it, so the router's own rules still decide:
  // replies to staff and platform sessions get through, and a customer gains no new way in.
  const mgmt = [...new Set([captiveIp, ...managementAddresses(management)].filter(Boolean))];
  return {
    addressList: [
      ...garden.map(address => ({ list: GARDEN_LIST, address, comment: TAG })),
      ...mgmt.map(address => ({ list: MGMT_LIST, address, comment: TAG }))
    ],
    filter: [
      ...equipment,
      { chain: 'forward', ...lan, 'dst-address-list': GARDEN_LIST, action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, protocol: 'udp', 'dst-port': '53', action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, protocol: 'tcp', 'dst-port': '53', action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, protocol: 'tcp', 'dst-address': captiveIp, 'dst-port': String(captivePort), action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, 'src-address-list': '!' + MGMT_LIST, 'dst-address-list': '!' + MGMT_LIST,
        action: 'reject', 'reject-with': 'icmp-admin-prohibited', comment: TAG }
    ],
    // Without this, an IPv6-capable customer simply carries on over IPv6.
    filter6: [
      ...equipment,
      { chain: 'forward', ...lan, protocol: 'udp', 'dst-port': '53', action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, protocol: 'tcp', 'dst-port': '53', action: 'accept', comment: TAG },
      { chain: 'forward', ...lan, action: 'reject', 'reject-with': 'icmp-admin-prohibited', comment: TAG }
    ],
    nat: [
      // In NAT, accept means "leave this alone": our equipment and the management network are not redirected.
      ...equipment.map(r => ({ ...r, chain: 'dstnat' })),
      { chain: 'dstnat', ...lan, 'dst-address-list': MGMT_LIST, action: 'accept', comment: TAG },
      { chain: 'dstnat', ...lan, protocol: 'tcp', 'dst-port': '80', 'dst-address-list': '!' + GARDEN_LIST,
        action: 'dst-nat', 'to-addresses': captiveIp, 'to-ports': String(captivePort), comment: TAG },
      { chain: 'srcnat', protocol: 'tcp', 'dst-address': captiveIp, 'dst-port': String(captivePort), action: 'masquerade', comment: TAG }
    ]
  };
}

const MENUS = { filter: '/rest/ip/firewall/filter', filter6: '/rest/ipv6/firewall/filter', nat: '/rest/ip/firewall/nat', addressList: '/rest/ip/firewall/address-list' };
const parse = (r) => { try { return JSON.parse(r.body); } catch { return null; } };
const isTrue = (v) => v === true || v === 'true';

/**
 * Remove everything we ever added. `call(method, path, body)` → { status, body }.
 * Returns how many items went. Safe to run on a router that was never suspended.
 */
export async function routerosClear(call) {
  let removed = 0;
  for (const [key, path] of Object.entries(MENUS)) {
    const r = await call('GET', path);
    if (r.status === 404 && key === 'filter6') continue;          // IPv6 package off: nothing there
    if (r.status >= 400) throw new Error(`Could not read ${path} (${r.status})`);
    for (const item of (parse(r) || []).filter(x => x.comment === TAG)) {
      const d = await call('DELETE', path + '/' + encodeURIComponent(item['.id']));
      if (d.status >= 400) throw new Error(`Could not remove ${path} ${item['.id']} (${d.status})`);
      removed++;
    }
  }
  return removed;
}

/** Add rules at the TOP of a chain, in order, above the first real (non-dynamic) rule. */
async function addAtTop(call, path, rules, chainOf = (r) => r.chain) {
  const cur = parse(await call('GET', path)) || [];
  for (const rule of rules) {
    const first = cur.find(x => x.chain === chainOf(rule) && !isTrue(x.dynamic) && x.comment !== TAG);
    const body = first ? { ...rule, 'place-before': first['.id'] } : rule;
    let r = await call('PUT', path, body);
    if (r.status >= 400 && first) {
      // Older builds refuse place-before on add. Add at the bottom, then move it up.
      r = await call('PUT', path, rule);
      const made = parse(r);
      if (r.status < 400 && made && made['.id']) await call('POST', path + '/move', { numbers: made['.id'], destination: first['.id'] });
    }
    if (r.status >= 400) throw new Error(`Could not add a ${rule.chain} rule (${r.status}: ${String(r.body || '').slice(0, 120)})`);
  }
}

/** The router's own LAN subnets: addresses on interfaces in its "LAN" list. Empty when unreadable. */
async function lanSubnets(call) {
  const members = parse(await call('GET', '/rest/interface/list/member')) || [];
  const lanIfs = new Set(members.filter(m => m.list === 'LAN').map(m => m.interface));
  const addrs = parse(await call('GET', '/rest/ip/address')) || [];
  return addrs.filter(a => lanIfs.has(a.interface) && parseCidr(a.address)).map(a => a.address);
}

/**
 * Connections already open (a video call, a download) would carry on through fasttrack. Drop the
 * customer's so the block takes effect now, not in twenty minutes — and nothing else.
 *
 * "The customer's" means: from one of the router's LAN subnets, not from our own equipment (found by
 * MAC in the ARP table), and neither end on the management network. Telling them apart by "private
 * address" is not enough: the overlays are private too, so that cut staff sessions, our equipment's
 * tunnels, and the router's own tunnel when its WAN sits behind a modem on 192.168.x.
 */
async function clearCustomerConnections(call, { protect = [], management = {} }) {
  const lans = await lanSubnets(call);
  if (!lans.length) return 0;                    // cannot tell whose is whose: leave everything alone
  const macs = new Set(equipmentMacs(management));
  const arp = parse(await call('GET', '/rest/ip/arp')) || [];
  const equipmentIps = new Set(arp.filter(a => macs.has(normalizeMac(a['mac-address']))).map(a => a.address));
  const mgmt = [...protect, ...managementAddresses(management)].filter(Boolean);
  const inAny = (list, ip) => list.some(c => inRange(c, ip));
  const host = (v) => String(v || '').replace(/:\d+$/, '');
  const conns = parse(await call('GET', '/rest/ip/firewall/connection')) || [];
  const victims = conns.filter(c => {
    const src = host(c['src-address']), dst = host(c['dst-address']);
    return c['.id'] && inAny(lans, src) && !equipmentIps.has(src) && !inAny(mgmt, src) && !inAny(mgmt, dst);
  });
  const deadline = Date.now() + 20000;
  let n = 0;
  for (const c of victims.slice(0, 1000)) {
    if (Date.now() > deadline) break;
    await call('DELETE', '/rest/ip/firewall/connection/' + encodeURIComponent(c['.id']));
    n++;
  }
  return n;
}

export async function routerosSuspend(call, plan, { protect = [], management = {} } = {}) {
  // The rules match on the LAN interface list; a router without one would have them match nothing
  // and the customer would carry on as normal while we report them suspended.
  const lists = parse(await call('GET', '/rest/interface/list')) || [];
  if (!lists.some(l => l.name === 'LAN')) throw new Error('This router has no "LAN" interface list — add one (with the LAN bridge in it) so the suspension knows which traffic is the customer\'s.');
  await routerosClear(call);
  for (const e of plan.addressList) {
    const r = await call('PUT', MENUS.addressList, e);
    if (r.status >= 400) throw new Error(`Could not add ${e.address} to the ${e.list} list (${r.status})`);
  }
  await addAtTop(call, MENUS.filter, plan.filter);
  await addAtTop(call, MENUS.nat, plan.nat);
  const v6 = await call('GET', MENUS.filter6);
  if (v6.status < 400) await addAtTop(call, MENUS.filter6, plan.filter6);
  try { await clearCustomerConnections(call, { protect, management }); } catch { /* best effort */ }
  return { applied: true };
}

export async function routerosIsSuspended(call) {
  const r = await call('GET', MENUS.filter);
  if (r.status >= 400) throw new Error(`Could not read the firewall (${r.status})`);
  return (parse(r) || []).some(x => x.comment === TAG && x.action === 'reject');
}

// ---- OpenWrt -------------------------------------------------------------------------------------

export const OW_PREFIX = 'netinv_susp_';

/**
 * The firewall zone holding the management overlay, found from what the router reports.
 *
 * interfaces: driver.interfaces() → { interfaces: [{ name, ips }], logical: [{ name, device, ipv4 }] }
 * firewall:   `uci get firewall` values → { sectionName: { '.type': 'zone', name, network } }
 */
export function findOverlayZone({ interfaces, firewall, mgmtAddress }) {
  const logical = (interfaces && interfaces.logical) || [];
  const devs = (interfaces && interfaces.interfaces) || [];
  const nets = new Set();
  for (const l of logical) if ((l.ipv4 || []).includes(mgmtAddress)) nets.add(l.name);
  const dev = devs.find(d => (d.ips || []).includes(mgmtAddress));
  if (dev) for (const l of logical) if (l.device === dev.name) nets.add(l.name);
  if (!nets.size) return null;
  for (const s of Object.values(firewall || {})) {
    if (s['.type'] !== 'zone') continue;
    const zn = Array.isArray(s.network) ? s.network : String(s.network || '').split(/\s+/).filter(Boolean);
    if (zn.some(n => nets.has(n))) return s.name;
  }
  return null;
}

/** UCI sections to add, in order. Named, so adding twice cannot duplicate and removing is exact. */
export function openwrtPlan({ captiveIp, captivePort, gardenIps, overlayZone, lanZone = 'lan', management = {} }) {
  const port = String(captivePort);
  const sections = [];
  const macs = equipmentMacs(management);
  const endpoints = ((management && management.endpoints) || []).filter(ip => isIP(ip));
  // Our own equipment behind the router keeps all its traffic (its tunnel, DNS, updates), and the
  // WireGuard hub's public address stays reachable for tunnels whose MAC is not on file. Replies to
  // management sessions need nothing: fw4 accepts established traffic before any rule. Management
  // overlay ranges get no ACCEPT here — that would open the overlay zone to the customer's LAN.
  if (macs.length) sections.push({ type: 'rule', name: OW_PREFIX + 'equipment', values: {
    name: 'netinv suspended: our equipment', src: lanZone, dest: '*', src_mac: macs, target: 'ACCEPT' } });
  if (endpoints.length) sections.push({ type: 'rule', name: OW_PREFIX + 'hub', values: {
    name: 'netinv suspended: WireGuard hub', src: lanZone, dest: '*', dest_ip: endpoints, target: 'ACCEPT' } });
  if (gardenIps.length) sections.push({ type: 'rule', name: OW_PREFIX + 'garden', values: {
    name: 'netinv suspended: payment sites', src: lanZone, dest: '*', proto: 'tcp', dest_port: '80 443', dest_ip: gardenIps, family: 'ipv4', target: 'ACCEPT' } });
  sections.push(
    { type: 'rule', name: OW_PREFIX + 'dns', values: { name: 'netinv suspended: DNS', src: lanZone, dest: '*', proto: 'tcp udp', dest_port: '53', target: 'ACCEPT' } },
    { type: 'rule', name: OW_PREFIX + 'portal', values: { name: 'netinv suspended: payment page', src: lanZone, dest: '*', proto: 'tcp', dest_ip: captiveIp, dest_port: port, target: 'ACCEPT' } },
    { type: 'rule', name: OW_PREFIX + 'block', values: { name: 'netinv suspended: everything else', src: lanZone, dest: '*', target: 'REJECT' } },
    { type: 'redirect', name: OW_PREFIX + 'http', values: { name: 'netinv suspended: web to payment page', src: lanZone, proto: 'tcp', src_dport: '80',
      // Not our equipment's web requests, and nothing addressed to the management network.
      ...(macs.length ? { src_mac: macs.map(m => '!' + m) } : {}),
      src_dip: [...new Set([captiveIp, ...managementAddresses(management)])].filter(a => parseCidr(a)).map(a => '!' + a),
      dest: overlayZone, dest_ip: captiveIp, dest_port: port, target: 'DNAT' } },
    { type: 'nat', name: OW_PREFIX + 'snat', values: { name: 'netinv suspended: as the router', src: overlayZone, proto: 'tcp', dest_ip: captiveIp, dest_port: port, target: 'MASQUERADE' } }
  );
  return sections;
}

/** Section names of ours currently present in `uci get firewall`. */
export const openwrtOurs = (firewall) => Object.keys(firewall || {}).filter(k => k.startsWith(OW_PREFIX));

// ---- one call per platform, used by the app and by tools/device-check.mjs ------------------------

/**
 * Put a RouterOS router into (or out of) the suspended state. `call(method, path, body)` talks REST.
 * Returns a short description of what changed; throws with a readable message when it cannot.
 */
export async function enforceRouterOS(call, { suspend, captiveIp, captivePort, garden, protect = [], management = {} }) {
  if (!suspend) { const n = await routerosClear(call); return n ? `removed ${n} rule(s)` : 'nothing to remove'; }
  await routerosSuspend(call, routerosPlan({ captiveIp, captivePort, garden, management }), { protect, management });
  if (!(await routerosIsSuspended(call))) throw new Error('The rules were sent but are not on the router');
  return 'suspension rules on';
}

/**
 * The same for OpenWrt, through the driver's UCI calls. Staged, then applied with an automatic
 * rollback: if the change cut us off, the router undoes it by itself within the timeout.
 */
export async function enforceOpenWrt(driver, { suspend, mgmtAddress, captiveIp, captivePort, gardenIps, management = {}, timeoutSeconds = 60 }) {
  if (!driver.uciGetAll) throw new Error("This device's driver cannot change the firewall");
  // `uci apply` applies EVERY staged change on the router, not just ours. If someone left edits
  // half-made in LuCI, they would go live with the suspension — refuse rather than do that.
  const pending = driver.uciChanges ? await driver.uciChanges() : [];
  if (pending.length) throw new Error(`The router has ${pending.length} unsaved configuration change(s) from elsewhere (LuCI?). Apply or revert them first.`);
  const fw = await driver.uciGetAll('firewall');
  if (!fw.ok) throw new Error('Could not read the firewall: ' + fw.error);
  const ours = openwrtOurs(fw.values);
  for (const name of ours) { const r = await driver.uciDelete('firewall', name); if (!r.ok) { await driver.uciRevert('firewall'); throw new Error(r.error); } }
  if (suspend) {
    const ifs = await driver.interfaces();
    const zone = findOverlayZone({ interfaces: ifs, firewall: fw.values, mgmtAddress });
    if (!zone) { await driver.uciRevert('firewall'); throw new Error('Could not find the firewall zone for the management network on this router'); }
    // With the overlay inside the LAN zone, "reject everything from the LAN" would also reject
    // management traffic passing through the router to equipment behind it.
    if (zone === 'lan') { await driver.uciRevert('firewall'); throw new Error('The management network is in this router\'s LAN firewall zone, so a suspension would cut management through it. Give the overlay its own zone first.'); }
    for (const sec of openwrtPlan({ captiveIp, captivePort, gardenIps, overlayZone: zone, management })) {
      const r = await driver.uciAdd('firewall', sec.type, sec.name, sec.values);
      if (!r.ok) { await driver.uciRevert('firewall'); throw new Error(`Could not stage ${sec.name}: ${r.error}`); }
    }
  } else if (!ours.length) return 'nothing to remove';
  const applied = await driver.applyConfirmed({ timeoutSeconds });
  if (!applied.ok) throw new Error(applied.error);
  return suspend ? 'suspension rules on' : `removed ${ours.length} section(s)`;
}

/** Is an OpenWrt router currently carrying our suspension sections? */
export async function openwrtIsSuspended(driver) {
  const fw = await driver.uciGetAll('firewall');
  if (!fw.ok) throw new Error('Could not read the firewall: ' + fw.error);
  return openwrtOurs(fw.values).includes(OW_PREFIX + 'block');
}
