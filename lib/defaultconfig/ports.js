// Which physical port is the WAN and which are LAN — the one thing a default config cannot
// guess.
//
// This is deliberately NOT a per-model table. Model product pages describe ports in prose ("five
// Gigabit ports", "2.5G"), and building a lookup from that is how you ship a config that bridges
// the wrong interface on a model you have never held. Instead the answer comes from what we
// already record about the device:
//
//   1. `iface_roles_json` on the device — the role mapping the platform already maintains and
//      shows in the UI (WAN1 / WAN2 / LAN / MGMT).
//   2. The interfaces the router itself reported (`interfaces_json`), so we know what exists.
//   3. A conservative fallback for a model we have no data on: ether1 is WAN, the rest are LAN —
//      which is what every RouterOS AP-router default config does anyway.
//
// A wrong answer here is survivable (LAN ports on the wrong side of the bridge still reach the
// router) but a wrong WAN is not worth guessing at silently, so a fallback is recorded as a
// warning rather than passed off as knowledge.

/** Roles we consider "not LAN". Anything unrecognised is treated as LAN so nothing is orphaned. */
const WAN_ROLES = new Set(['WAN', 'WAN1', 'WAN2', 'WAN3', 'INTERNET', 'UPLINK']);

const roleOf = (roles, name) => String((roles && roles[name]) || '').trim().toUpperCase();

/**
 * Resolve the port plan for a device.
 *
 * Returns {
 *   wan:     [iface, …]   interfaces that face the internet (may be empty → warning)
 *   lan:     [iface, …]   interfaces to bridge and put the LAN list on
 *   bridge:  iface|null   an existing bridge to build on, or null to create one
 *   source:  'roles' | 'interfaces' | 'fallback'
 *   warnings: [string]
 * }
 */
export function portPlan(device = {}) {
  const warnings = [];
  let roles = {};
  try { roles = JSON.parse(device.iface_roles_json || '{}'); } catch { warnings.push('Interface roles could not be read; using a default layout.'); }
  let ifaces = [];
  try { ifaces = JSON.parse(device.interfaces_json || '[]'); } catch {}

  // Names the router reported, if we have them. Anything else in `roles` is still honoured.
  const known = new Set();
  const bridgeCandidates = [];
  for (const raw of Array.isArray(ifaces) ? ifaces : []) {
    const n = typeof raw === 'string' ? raw : (raw && (raw.name || raw['.id']));
    if (!n) continue;
    const t = typeof raw === 'object' && raw ? String(raw.type || '') : '';
    // `br-lan` is OpenWrt's standard bridge and does not start with "bridge", so matching only
    // /^bridge/ treated the LAN bridge as a physical port.
    if (/bridge/i.test(t) || /^br[-_]/i.test(n) || /^bridge/i.test(n)) { bridgeCandidates.push(n); continue; }
    if (/^(lo|wireguard|wg|vlan|pppoe|zerotier|zt|lte|mhi|rmnet|wifi|wlan|ra[0-9]|rax[0-9]|apcli|sfp)/i.test(n)) continue;
    known.add(n);
  }
  for (const n of Object.keys(roles)) if (!/^(bridge|br[-_]|wg|zerotier|zt|vlan|lo)/i.test(n) && !bridgeCandidates.includes(n)) known.add(n);

  const wan = [], lan = [];
  for (const n of known) {
    const r = roleOf(roles, n);
    if (r === 'MGMT' || r === 'DISABLED') continue;    // deliberately not part of the bridge
    if (WAN_ROLES.has(r)) wan.push(n); else lan.push(n);
  }

  // The bridge: prefer one the device already calls a LAN carrier, else one we will create.
  let bridge = null;
  for (const b of bridgeCandidates) {
    if (roleOf(roles, b) === 'WAN' || WAN_ROLES.has(roleOf(roles, b))) continue;
    bridge = b; break;
  }

  let source = 'roles';
  if (!wan.length || !lan.length) {
    // No usable roles. Fall back to the RouterOS convention, and say so.
    source = 'fallback';
    const eth = [...known].filter(n => /^ether\d+/i.test(n)).sort((a, b) => portNum(a) - portNum(b));
    if (eth.length) {
      wan.length = 0; lan.length = 0;
      wan.push(eth[0]);
      for (const e of eth.slice(1)) lan.push(e);
      warnings.push(`Port roles were not set on this device, so ether1 was assumed to be WAN and the rest LAN. Set the interface roles to make this exact.`);
    } else if (known.size) {
      // Non-ethernet names (e.g. sfp-sfpplus1 as the only uplink): first is WAN.
      const all = [...known].sort();
      wan.length = 0; lan.length = 0;
      wan.push(all[0]);
      for (const n of all.slice(1)) lan.push(n);
      warnings.push('No ethernet ports were recognisable; the first interface was assumed to be WAN.');
    }
    if (!known.size) {
      warnings.push('No interfaces are on record for this device, so its ports cannot be planned. The generated config will create the LAN side only.');
    }
  }

  const sortByNum = (a, b) => portNum(a) - portNum(b);
  return { wan: wan.sort(sortByNum), lan: lan.sort(sortByNum), bridge, source, warnings };
}

function portNum(n) {
  const m = String(n).match(/(\d+)$/);
  return m ? Number(m[1]) : 999;
}

/** The wireless stack this router has, or null when it has no radios on record. */
export function wirelessStack(model = {}) {
  const hasWifi = model.has_wifi === 1 || model.has_wifi === true || model.has_wifi === '1';
  if (!hasWifi) return null;
  const name = String(model.model || '');
  // ax/be hardware ships wifi-qcom(_be) and exposes /interface/wifi. Pre-ax ships the legacy
  // wireless package and exposes /interface/wireless. This decides which menu the config speaks
  // to; the generated script also re-checks at runtime so a wrong guess degrades instead of
  // killing the rest of the config.
  if (/\b(ax|be)\b/i.test(name) || /ax\d|ax\s/i.test(name)) return 'wifi';
  return 'wireless';
}
