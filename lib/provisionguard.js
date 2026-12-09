// Who may download a router's stage-2 configuration, and when.
//
// THE PROBLEM
// Stage 2 contains the router's WireGuard private key, its root password and its WiFi key. It is
// fetched with ONE token shared by every unit, baked into ROM — so anyone who extracts it from one
// unit or one image, and reads a serial off a label, could pull any unit's credentials, as often as
// they liked, with nothing noticing.
//
// THE RULES (pure functions here, so they are tested without a server)
//   1. Constant-time token comparison; the token may arrive in a POST body (preferred — URLs end up in
//      access logs) or, for units already in the field, the query string.
//   2. A unit whose management tunnel is LIVE does not need its configuration: it is managed. A
//      request for it then is either a test or someone else holding the token, so it is refused —
//      unless an operator armed that device for a re-fetch. A reset unit has no tunnel, so the
//      legitimate case is never blocked. If the hub cannot be read, the request is allowed and the
//      fact is recorded: stranding a reset router is worse than one unrecorded fetch.
//   3. At most N serves per serial per hour. A real unit fetches once or twice; dozens means a loop or
//      a harvest, and both should stop.
//   4. Every serve and every refusal is reported (audit + email) with the source address.

import { timingSafeEqual } from 'node:crypto';

export const LIVE_HANDSHAKE_SECONDS = 180;
export const MAX_SERVES_PER_HOUR = 6;

/** Constant-time string comparison; false for any missing value. */
export function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(a, b); } catch { return false; }
}

/** The token from a request: body first, then query. Also says where it came from. */
export function tokenFrom(req) {
  const body = req && req.body && typeof req.body === 'object' ? req.body.token : undefined;
  if (body) return { token: String(body), via: 'body' };
  const q = req && req.query ? req.query.token : undefined;
  if (q) return { token: String(q), via: 'query' };
  return { token: '', via: 'none' };
}

/**
 * Is this device's tunnel live right now, according to the hub?
 * @returns {{ known: boolean, live: boolean, seconds: number|null }}
 */
export function tunnelState(device, hubStatus, now = Date.now()) {
  if (!device || !device.wg_public_key) return { known: true, live: false, seconds: null };
  if (!hubStatus || !hubStatus.available || !Array.isArray(hubStatus.peers)) return { known: false, live: false, seconds: null };
  const p = hubStatus.peers.find((x) => x.public_key === device.wg_public_key);
  if (!p || !p.last_handshake) return { known: true, live: false, seconds: null };
  const secs = Math.max(0, Math.floor((now - Date.parse(p.last_handshake)) / 1000));
  return { known: true, live: secs < LIVE_HANDSHAKE_SECONDS, seconds: secs };
}

/** In-memory per-serial counters and operator arming. One instance per server process. */
export function createGuard({ maxPerHour = MAX_SERVES_PER_HOUR, now = () => Date.now() } = {}) {
  const serves = new Map(); // serial -> [timestamps]
  const armed = new Map();  // serial -> expiry ms
  const notified = new Map(); // 'refused:serial' -> last email ms

  const key = (s) => String(s || '').toUpperCase();
  const recent = (s) => (serves.get(key(s)) || []).filter((t) => now() - t < 3600_000);

  return {
    /** Allow one re-fetch for a unit whose tunnel is up (an operator re-provisioning on purpose). */
    arm(serial, minutes = 30) { armed.set(key(serial), now() + minutes * 60_000); },
    isArmed(serial) { const t = armed.get(key(serial)); return !!t && t > now(); },
    disarm(serial) { armed.delete(key(serial)); },

    /**
     * Decide whether to serve.
     * @returns {{ allow: boolean, reason: string, status?: number }}
     */
    decide({ serial, tunnel }) {
      if (recent(serial).length >= maxPerHour) {
        return { allow: false, status: 429, reason: `rate limit: ${maxPerHour} configurations per hour for this serial` };
      }
      if (tunnel && tunnel.live && !this.isArmed(serial)) {
        return { allow: false, status: 409, reason: `management tunnel is live (handshake ${tunnel.seconds}s ago); arm the device to re-provision it` };
      }
      return { allow: true, reason: tunnel && !tunnel.known ? 'hub unreadable; served without the live-tunnel check' : (tunnel && tunnel.live ? 'armed by an operator' : 'no live tunnel') };
    },

    /**
     * Should this event be emailed? Serves always are. Refusals at most once an hour per serial: a unit
     * that keeps asking (it retries every 5 minutes, forever) must not become an email every 5 minutes.
     */
    shouldNotify(serial, kind) {
      if (kind !== 'refused') return true;
      const k = 'refused:' + key(serial), t = notified.get(k);
      if (t && now() - t < 3600_000) return false;
      notified.set(k, now()); return true;
    },

    /** Record a serve. Arming is one-shot: it is consumed by the serve it allowed. */
    record(serial) {
      const r = recent(serial); r.push(now()); serves.set(key(serial), r);
      armed.delete(key(serial));
    }
  };
}
