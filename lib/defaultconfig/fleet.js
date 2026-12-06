// Fleet defaults for the LAN side of a generated default config.
//
// A default config has to put the router somewhere, and the right answer is not a constant: a
// site that has been on 10.20.1.0/24 should come back on 10.20.1.0/24, not on whatever we happen
// to hardcode. So the value is learned from hardware we already manage, in three steps, each one
// used only when the previous has nothing:
//
//   1. what this device itself last reported (so a reset unit returns to its own subnet);
//   2. the most common value across the live fleet (a sensible default for a brand-new unit);
//   3. a documented fallback, used only when the fleet has nothing to say.
//
// Every value stays editable in Settings. A manual value always wins over the fleet — the
// suggestion is a starting point, not an override of a human decision.

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CIDR4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/([0-9]|[12]\d|3[0-2])$/;

export const FALLBACK_LAN = '192.168.88.1/24';
export const FALLBACK_DNS = '1.1.1.1,8.8.8.8';

/** Private ranges, which is what a LAN address should be. */
export function isPrivateV4(ip) {
  if (!IPV4.test(String(ip || ''))) return false;
  const [a, b] = String(ip).split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;   // CGNAT, seen on some ISP handoffs
  return false;
}

/** "192.168.88.1/24" or nothing. Accepts a bare hyphen or slash typo rather than failing loudly. */
export function normaliseLanAddress(v) {
  const s = String(v || '').trim().replace('-', '/');
  return CIDR4.test(s) ? s : null;
}

/**
 * Pick the LAN address out of a RouterOS `/ip address` listing.
 *
 * The management address is excluded — putting the LAN on our own management subnet would be a
 * collision waiting to happen at the first site — as are public addresses. A bridge wins over a
 * bare port, because a bridge is what a LAN actually is.
 */
export function extractLanAddress(addresses, { mgmtAddress = '', lanIfaces = [] } = {}) {
  const mgmt = String(mgmtAddress || '').split('/')[0];
  const lan = new Set((lanIfaces || []).map(n => String(n)));
  let best = null, bestScore = -1;
  for (const a of Array.isArray(addresses) ? addresses : []) {
    const cidr = String(a && a.address || '').trim();
    if (!CIDR4.test(cidr)) continue;
    const ip = cidr.split('/')[0];
    if (!isPrivateV4(ip)) continue;
    if (mgmt && ip === mgmt) continue;
    if (ip.startsWith('169.254.')) continue;                 // link-local, not a real LAN
    const ifn = String(a.interface || '');
    let score = 0;
    if (lan.has(ifn)) score += 4;
    if (/^bridge/i.test(ifn)) score += 2;
    if (!/^(wg|zerotier|zt|lte|pppoe|vlan)/i.test(ifn)) score += 1;
    if (score > bestScore) { best = cidr; bestScore = score; }
  }
  return best;
}

/** "255.255.255.0" → 24. UCI stores a netmask where everything else wants a prefix length. */
export function maskToBits(mask) {
  const m = String(mask || '').trim();
  if (!IPV4.test(m)) return null;
  const bin = m.split('.').map(o => Number(o).toString(2).padStart(8, '0')).join('');
  if (!/^1*0*$/.test(bin)) return null;            // not a contiguous mask
  return bin.split('1').length - 1;
}

/** "1.1.1.1, 8.8.8.8" → "1.1.1.1,8.8.8.8", or null when there is nothing usable. */
export function normaliseDns(v) {
  const parts = String(v || '').split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  const good = parts.filter(p => IPV4.test(p));
  if (!good.length || good.length !== parts.length) return null;
  return [...new Set(good)].slice(0, 3).join(',');
}

/**
 * The most common value across live devices, with how many said it.
 *
 * `usable` is false when the top value is not a majority: a tie, or a single device out of several.
 * That matters more than it sounds — with two sites reporting 10.17.17.1/24 and 10.148.38.1/24, the
 * "most common" is one site's subnet, and handing that to a brand-new unit would put it on a
 * collision course with that customer. A suggestion we would not stand behind is worse than none.
 */
export function mostCommon(values) {
  const counts = new Map();
  for (const v of values) {
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const total = values.filter(Boolean).length;
  if (!counts.size) return { value: null, count: 0, total, usable: false };
  const ranked = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1));
  const [value, count] = ranked[0];
  const runnerUp = ranked[1] ? ranked[1][1] : 0;
  // A clear majority: more than any other value, and more than one device agreeing.
  const usable = count >= 2 && count > runnerUp;
  return { value: usable ? value : null, count, total, usable, tied: count === runnerUp && runnerUp > 0, candidate: value };
}

/**
 * Fleet-wide suggestions. `devices` are rows with lan_address / dns_servers (already filtered to
 * non-archived by the caller, so the archived rule stays in one place).
 */
export function fleetDefaults(devices) {
  const rows = Array.isArray(devices) ? devices : [];
  return {
    lanAddress: mostCommon(rows.map(d => normaliseLanAddress(d.lan_address))),
    dnsServers: mostCommon(rows.map(d => normaliseDns(d.dns_servers)))
  };
}

/**
 * Resolve the values one device should be generated with.
 *
 * Precedence: the device's own record, then a manual setting, then the fleet suggestion, then the
 * fallback. Manual sits below the device's own history on purpose — a unit that was on 10.20.1.0/24
 * must not be moved to the fleet default just because somebody typed one into Settings.
 */
export function resolveForDevice(device, manual, fleet) {
  const own = normaliseLanAddress(device && device.lan_address);
  const man = normaliseLanAddress(manual && manual.lanAddress);
  const sug = normaliseLanAddress(fleet && fleet.lanAddress && fleet.lanAddress.value);
  return {
    lanAddress: own || man || sug || FALLBACK_LAN,
    lanSource: own ? 'device' : man ? 'manual' : sug ? 'fleet' : 'fallback',
    dnsServers: normaliseDns(device && device.dns_servers) || normaliseDns(manual && manual.dnsServers)
      || normaliseDns(fleet && fleet.dnsServers && fleet.dnsServers.value) || FALLBACK_DNS
  };
}
