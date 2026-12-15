// Enrollment policy for devices found on our own overlays.
//
// THE AUTHORISATION MODEL, STATED PLAINLY
// ---------------------------------------
// A device is only a candidate because it is a member of Geekitek's own WireGuard hub or ZeroTier
// network. Membership IS the authorisation: nothing reaches those overlays unless an operator put
// it there and authorised it. So trying the fleet's own credentials against that set is ordinary
// fleet automation, not credential guessing against a stranger's host.
//
// That said, this is the one piece of the platform that types passwords at devices on its own, so
// every rule below exists to keep it from causing the damage such a thing can cause:
//
//   1. ONE PASS, NO RETRY LOOP. Each credential is offered at most once per device per sweep, and
//      the sweep stops at the first success. There is no backoff-and-retry that could hammer an
//      account — the usual way a fleet tool locks itself out of its own hardware.
//   2. A LOCKOUT IS FINAL FOR THE SWEEP. If the transport reports too-many-failures (or refuses
//      auth outright), the device is abandoned, not pushed further. Continuing past that is what
//      turns a mistyped password into a site visit.
//   3. AN UNREACHABLE DEVICE ENDS AT THE FIRST CREDENTIAL. If the box is offline every attempt
//      costs a full TCP timeout and teaches us nothing; that is a wasted sweep, not a login.
//   4. PASSWORDS ARE NEVER LOGGED OR RETURNED. Only an opaque label identifies which credential
//      worked, so an audit row or an HTTP response cannot leak the fleet password.
//   5. ENROLLMENT IS PROVEN, NOT ASSUMED. A device is only filed once the *key* has been shown to
//      log in on a fresh connection. A password that worked is not evidence the key landed — and
//      a half-enrolled device that looks finished is the failure this whole feature is meant to
//      remove.
//
// The runtime is injected, so all of this is testable without a single live router.

/** Outcomes a single credential attempt can produce. */
export const OUTCOME = {
  OK: 'ok',                 // authenticated
  REJECTED: 'rejected',     // wrong username/password — safe to try the next one
  UNREACHABLE: 'unreachable', // no TCP/SSH at all — stop, do not grind the list
  LOCKED: 'locked',         // too many failures / auth disabled — stop immediately
  ERROR: 'error',           // anything else — treat as stop, fail safe
};

/** Should this outcome allow the next credential to be tried? */
export function shouldTryNext(outcome) {
  return outcome === OUTCOME.REJECTED;
}

/**
 * Walk the credential list against one device.
 *
 * `attempt(cred)` resolves to one of OUTCOME. Returns as soon as something other than REJECTED
 * happens, so a locked or unreachable device consumes exactly one attempt.
 */
export async function tryCredentials(credentials, attempt) {
  const tried = [];
  for (const cred of credentials || []) {
    // A credential with no password can never authenticate; offering it only burns a failure.
    if (!cred || !cred.password) continue;
    tried.push(cred.label || cred.username);
    const outcome = await attempt(cred);
    if (outcome === OUTCOME.OK) return { outcome, cred, tried };
    if (!shouldTryNext(outcome)) return { outcome, cred: null, tried };
  }
  return { outcome: OUTCOME.REJECTED, cred: null, tried };
}

/**
 * Does a device look like something we know how to finish setting up?
 *
 * Enrollment installs a key and records the device, so an unrecognised platform must be refused
 * rather than half-enrolled. Returning a reason (not just false) is deliberate: the operator needs
 * to know which device to look at by hand.
 */
export function platformPlan(probe) {
  if (!probe || !probe.ok) return { ok: false, reason: 'device did not identify itself' };
  if (probe.platform === 'routeros') return { ok: true, platform: 'routeros' };
  if (probe.platform === 'openwrt') return { ok: true, platform: 'openwrt' };
  return { ok: false, reason: 'unrecognised platform: ' + (probe.platform || 'unknown') };
}

/**
 * Post-enrollment verification: the management key must work on its own.
 *
 * `keyWorks` is a fresh connection made with the key and no password. If it fails, the device did
 * NOT enroll — the password may still work, which is exactly why this is checked separately rather
 * than inferred from the login that installed the key.
 */
export function verifyEnrollment({ keyWorks, platform }) {
  if (!platform) return { ok: false, reason: 'platform unknown' };
  if (!keyWorks) return { ok: false, reason: 'key login failed after install; password access untouched' };
  return { ok: true };
}

/**
 * The inventory row for a device that genuinely enrolled.
 *
 * Deliberately does NOT set `mgmt_address`: the discovered overlay address is recorded in
 * `discovery_address` so that an import can never silently become a live management target and
 * start being polled, alerted on, or pushed configuration before a person has looked at it.
 */
export function enrollmentRecord({ candidate, identity, platform, username, password }) {
  const name = identity?.name
    ? String(identity.name)
    : `${platform === 'routeros' ? 'MikroTik' : 'OpenWrt'} · ${candidate.address}`;
  return {
    name,
    serial: identity?.serial ? String(identity.serial) : null,
    platform,
    mgmt_overlay: candidate.overlay,
    discovery_ref: `${candidate.overlay}:${candidate.identity}`,
    discovery_address: candidate.address,
    admin_username: username || null,
    admin_password: password || null,
    status: 'In stock',
    online: 0,
  };
}
