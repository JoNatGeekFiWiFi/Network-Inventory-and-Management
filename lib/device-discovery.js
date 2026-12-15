// Find managed hardware that is reachable on our overlays but is not in inventory yet, and recover
// access to a device whose stored login has drifted — all without anyone SSHing in by hand.
//
// Two jobs, one shape:
//   1. DISCOVERY. The WireGuard hub and the ZeroTier network both know every node that has ever
//      connected. Inventory knows every device we have recorded. The difference is a device sitting
//      on our overlay that nobody has filed — a replacement someone swapped in, a unit re-flashed on
//      the bench, a reset that came back on a fresh key. We log in with the credentials we already
//      hold for our own fleet, read its identity, and file it as unassigned for staff to place on a
//      customer or POP.
//   2. RE-LOGIN. A device whose stored password no longer works is not necessarily lost — it may
//      have been reset to a different one of our standard credentials. Rather than roll a truck, we
//      try the same credential set until one authenticates, then record which one worked.
//
// Everything here is pure. The actual logging-in is injected as a probe, so the policy that decides
// "which address, which credential, keep going or stop" is testable without a single live device,
// and the decision that matters most — do NOT keep trying a box that is simply offline — is a plain
// unit test rather than a thing we find out in production against a customer's router.

/** The management address for a WireGuard peer is the /32 it is allowed to use on the overlay. */
function wgMgmtIp(allowedIps) {
  for (const a of allowedIps || []) {
    const ip = String(a).trim().split('/')[0];
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  }
  return null;
}

/** ZeroTier hands back assignments in a couple of shapes depending on API version. */
function ztMgmtIp(member) {
  const a = (member && (member.ipAssignments || (member.config && member.config.ipAssignments))) || [];
  const ip = String(a[0] || '').trim();
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : null;
}
const ztNode = (member) => String((member && (member.nodeId || member.id || member.address)) || '').toLowerCase();

/**
 * Split everything on the overlays into what we already have and what we do not.
 *
 * A WireGuard peer is ours if its public key matches a device; a ZeroTier member is ours if its
 * node id matches. Matching on the overlay identity, never on the address, because addresses get
 * reused and a reused address is exactly the case that must NOT look like a known device.
 */
export function classifyMembers({ wgPeers = [], ztMembers = [], devices = [] } = {}) {
  const wgKnown = new Set((devices || []).map(d => d.wg_public_key).filter(Boolean));
  const ztKnown = new Set((devices || []).map(d => String(d.zt_node_id || '').toLowerCase()).filter(Boolean));
  const known = [], unknown = [];

  for (const p of wgPeers || []) {
    if (!p || !p.public_key) continue;
    const rec = {
      overlay: 'WireGuard',
      wg_public_key: p.public_key,
      mgmt_address: wgMgmtIp(p.allowed_ips),
      online: !!p.online,
      last_handshake: p.last_handshake || null,
    };
    (wgKnown.has(p.public_key) ? known : unknown).push(rec);
  }
  for (const m of ztMembers || []) {
    const node = ztNode(m);
    if (!node) continue;
    const rec = {
      overlay: 'ZeroTier',
      zt_node_id: node,
      mgmt_address: ztMgmtIp(m),
      online: !!(m && m.online),
      name: (m && m.name) || null,
    };
    (ztKnown.has(node) ? known : unknown).push(rec);
  }
  return { known, unknown };
}

/** Candidates worth trying to log into: unknown, and with an address to reach them on. */
export function enrollable(unknown) {
  return (unknown || []).filter(c => c.mgmt_address);
}

/**
 * Our standard credential set, in the order it should be tried, de-duplicated. Blank entries and
 * anything missing a password are dropped — an empty password must never be tried against a device.
 */
export function orderedCredentials(list) {
  const out = [], seen = new Set();
  for (const c of list || []) {
    const username = String((c && c.username) || '').trim() || 'root';
    const password = String((c && (c.password ?? '')) );
    if (!password) continue;
    const k = username + '\n' + password;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ username, password, note: (c && c.note) || null });
  }
  return out;
}

/**
 * Was this failure a rejected login, or an unreachable/other failure?
 *
 * This is the whole safety of the re-login path. An offline unit, a timeout, a refused connection
 * must NOT march through the credential list — that is pointless load on a box that cannot answer,
 * and against some firmware it is how you lock an account. Only an actual authentication rejection
 * justifies trying the next credential. When in doubt we treat it as NOT an auth failure and stop.
 */
export function isAuthFailure(err) {
  const s = String((err && (err.code || err.message)) || err || '').toLowerCase();
  if (!s) return false;
  // Unreachable / transport problems — stop, do not try more credentials.
  if (/timed?\s*out|etimedout|econnrefused|ehostunreach|enetunreach|enotfound|refused|unreachable|no route|closed|reset by peer|handshake|offline/.test(s)) return false;
  // Clear authentication rejections — try the next credential.
  return /auth|permission denied|denied|invalid (user|password|login|credential)|bad password|login failed|unauthor|403|401|access denied/.test(s);
}

/**
 * Try credentials against one host until one authenticates.
 *
 * `probe(cred)` must resolve to { ok:true, identity } on success, or throw. Pure given the probe:
 *   - stops and returns on the first credential that works,
 *   - on an auth rejection, moves to the next credential,
 *   - on anything else (offline, timeout) stops immediately — the box cannot answer, so trying more
 *     credentials proves nothing and only adds load.
 * Returns { ok, credential?, identity?, tried, reason }. The password is never placed in `reason`.
 */
export async function attemptCredentials(creds, probe) {
  const list = Array.isArray(creds) ? creds : [];
  let tried = 0;
  for (const cred of list) {
    tried++;
    try {
      const r = await probe(cred);
      if (r && r.ok) return { ok: true, credential: cred, identity: r.identity || {}, tried, reason: null };
      // A probe that returns a falsy ok without throwing is treated as a rejection.
    } catch (err) {
      if (!isAuthFailure(err)) {
        return { ok: false, tried, reason: 'unreachable', detail: String((err && err.code) || (err && err.message) || 'error') };
      }
      // else: rejected, try the next credential
    }
  }
  return { ok: false, tried, reason: list.length ? 'no-credential-matched' : 'no-credentials' };
}

/**
 * Turn a working login into a device row to file. Identity fields win when present; the overlay
 * identity and address are always carried so the row can be found again and is reachable. Credential
 * fields are passed through for the caller to store — they are NOT logged here.
 */
export function enrollmentRecord(candidate, identity, credential) {
  const id = identity || {};
  return {
    name: id.hostname || id.name || candidate.name || (candidate.mgmt_address ? 'Discovered ' + candidate.mgmt_address : 'Discovered device'),
    serial: id.serial || id.board_serial || null,
    mac: (id.mac || id.lan_mac || '').toUpperCase() || null,
    model_hint: id.model || id.board_name || null,
    platform: id.platform || candidate.platform || null,
    status: 'Discovered',
    assigned_type: null,
    online: candidate.online ? 1 : 0,
    management_mode: 'platform',
    mgmt_overlay: candidate.overlay,
    mgmt_address: candidate.mgmt_address,
    wg_public_key: candidate.wg_public_key || null,
    zt_node_id: candidate.zt_node_id || null,
    admin_username: credential ? credential.username : null,
    admin_password: credential ? credential.password : null,
  };
}
