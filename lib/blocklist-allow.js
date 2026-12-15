// The blocklist is harvested from failed logins and pushed to every router as an input DROP.
// If one of our own public addresses ever lands on it — a mistyped management login, a NAT we share
// with the world, a range somebody pastes in by hand — that DROP goes out to the whole fleet and we
// lock ourselves out of every router at once. The router-side reconcile already refuses an exact
// match on the router's own address, but that is the last line, it is per-router, and it only sees a
// bare IP, never a range that happens to cover us.
//
// This is the first line: a small operator-owned allowlist that is subtracted from the wanted set
// BEFORE anything is pushed. Entries may be a single address or a CIDR range, so one "/24 of ours"
// covers a block without listing every address. Pure on purpose — an off-by-one in a mask here is
// the difference between protected and silently blocked.
import { inRange, parseCidr } from './ipam.js';

/** Keep only well-formed IPv4 / CIDR allow entries; drop blanks and garbage rather than throw. */
export function normaliseAllow(entries) {
  const out = [];
  const seen = new Set();
  for (const raw of entries || []) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s || !parseCidr(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Is this single address covered by any allow entry (exact address or a range that contains it)? */
export function isAllowed(ip, entries) {
  const list = normaliseAllow(entries);
  return list.some(e => inRange(e, ip));
}

/**
 * Split the wanted block set against the allowlist.
 * Returns { ips } — safe to push — and { held } — [{ ip, by }] the entry that protected each one,
 * so the UI can show exactly what was withheld and why.
 */
export function filterBlocklist(ips, entries) {
  const list = normaliseAllow(entries);
  const kept = [];
  const held = [];
  for (const ip of ips || []) {
    const by = list.find(e => inRange(e, ip));
    if (by) held.push({ ip, by });
    else kept.push(ip);
  }
  return { ips: kept, held };
}
