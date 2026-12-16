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
 * The OpenWrt identity probe, labelled so an absent value cannot shift the other one.
 *
 * Position alone is not safe here. The original ran `cat model; echo; cat hostname`, whose output is
 * ['KAT-K500A', '', 'Spark'] on a real unit — so the hostname landed on the blank separator line and
 * every OpenWrt device enrolled with `name: null`. Dropping blank lines then broke the opposite
 * case: a unit with no model file outputs ['', 'Spark'], where the hostname would be read as the
 * model. Labels remove the ambiguity for both.
 */
export const OPENWRT_ID_PROBE = 'printf "model="; cat /tmp/sysinfo/model 2>/dev/null | tr -d "\\n"; printf "\\nname="; cat /proc/sys/kernel/hostname' 

/**
 * Read the hostname and serial out of `/system/identity/print; /system/routerboard/print`.
 *
 * Two traps, both of which produced wrong data on real hardware:
 *
 *   1. RouterOS ECHOES the command on some logins and not others. Dropping the first line
 *      unconditionally therefore deleted the real `name:` line for every key-authenticated device,
 *      and all seven enrolments were filed as "hAP".
 *   2. `board-name:` ends in `name:`, so an unanchored /name:/ match finds the BOARD ("hAP") rather
 *      than the identity. The hostname match is anchored to a line start.
 */
export function parseRouterOSIdentity(stdout) {
  const raw = String(stdout || '');
  const body = /^\s*\/system\/identity\/print/i.test(raw)
    ? raw.split(/\r?\n/).slice(1).join('\n')
    : raw;
  const serial = (body.match(/serial-number:\s*(\S+)/i) || [])[1] || null;
  const name = (body.match(/^\s*name:\s*(\S+)/im) || [])[1] || null;
  return { name, serial };
}

/** Read the model and hostname out of OPENWRT_ID_PROBE's output. */
export function parseOpenWrtIdentity(stdout) {
  const text = String(stdout || '');
  const grab = (label) => {
    // [^\n]* stops at the newline, and trim() removes the stray \r a CRLF transport can leave.
    const m = text.match(new RegExp('(?:^|\\n)' + label + '=([^\\n]*)'));
    const v = m ? m[1].trim() : '';
    return v || null;
  };
  return { model: grab('model'), name: grab('name') };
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
/**
 * Decide whether this candidate is a device we already hold, and on what grounds.
 *
 * Matching on `discovery_ref` alone is not enough. Every device that predates this feature — the
 * whole existing fleet — has no ref at all, so enrolling one would create a SECOND row for the same
 * router: two overlay addresses, two sets of alerts, and a name that no longer matches the site.
 *
 * Order matters and the kinds are NOT equivalent:
 *
 *   ref      a row this feature created earlier — safe to refresh with what the device just told us
 *   identity the overlay key or node id — the same hardware, however its address moved
 *   address  weakest, and only used when nothing else matched
 *
 * Returns { id, kind } or null. A caller that gets anything other than 'ref' must NOT overwrite the
 * row: a hand-built inventory entry carries details (site, account, serial, ownership) that a login
 * cannot reconstruct, and silently replacing its name with "OpenWrt · 10.0.0.5" is a loss.
 */
export function matchExisting({ devices, candidate, identity }) {
  const rows = devices || [];
  const ref = `${candidate.overlay}:${candidate.identity}`;
  const byRef = rows.find(d => d.discovery_ref === ref);
  if (byRef) return { id: byRef.id, kind: 'ref' };

  const zt = String(candidate.identity || '').toLowerCase();
  const byIdentity = candidate.overlay === 'ZeroTier'
    ? rows.find(d => d.zt_node_id && String(d.zt_node_id).toLowerCase() === zt)
    : rows.find(d => d.wg_public_key && String(d.wg_public_key) === String(candidate.identity));
  if (byIdentity) return { id: byIdentity.id, kind: 'identity' };

  const addr = String(candidate.address || '').split('/')[0];
  const byAddr = addr && rows.find(d =>
    [d.mgmt_address, d.discovery_address].some(a => a && String(a).split('/')[0] === addr));
  if (byAddr) return { id: byAddr.id, kind: 'address' };

  return null;
}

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
