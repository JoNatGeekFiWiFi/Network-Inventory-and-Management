// Overlay discovery + credential recovery policy. Pure — no live device, no WireGuard, no network.
import { classifyMembers, enrollable, orderedCredentials, isAuthFailure, attemptCredentials, enrollmentRecord } from '../lib/device-discovery.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };

// ---- classifyMembers ----
{
  const devices = [
    { wg_public_key: 'KNOWNwgKEYaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa=' },
    { zt_node_id: 'ABCDEF0011' },
  ];
  const wgPeers = [
    { public_key: 'KNOWNwgKEYaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa=', allowed_ips: ['10.147.21.2/32'], online: true },
    { public_key: 'NEWwgKEYbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb=', allowed_ips: ['10.147.21.9/32'], online: false, last_handshake: '2026-12-15T00:00:00.000Z' },
  ];
  const ztMembers = [
    { nodeId: 'abcdef0011', ipAssignments: ['10.241.0.5'], online: true },        // known (case-insensitive)
    { id: '9911aabbcc', config: { ipAssignments: ['10.241.0.9'] }, online: true, name: 'bench-unit' }, // new, nested shape
    { nodeId: '', ipAssignments: [] },                                            // junk, dropped
  ];
  const { known, unknown } = classifyMembers({ wgPeers, ztMembers, devices });
  ok(known.length === 2, 'the known WireGuard key and ZeroTier node are recognised');
  ok(unknown.length === 2, 'two genuinely new members are surfaced');
  const wgNew = unknown.find(u => u.overlay === 'WireGuard');
  ok(wgNew && wgNew.mgmt_address === '10.147.21.9', 'new WireGuard peer carries its /32 as the management address');
  const ztNew = unknown.find(u => u.overlay === 'ZeroTier');
  ok(ztNew && ztNew.zt_node_id === '9911aabbcc' && ztNew.mgmt_address === '10.241.0.9', 'new ZeroTier member read from the nested config shape');
}
{
  // A reused address on a NEW key must look new, not known.
  const devices = [{ wg_public_key: 'OLDkeyaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa=', mgmt_address: '10.147.21.2' }];
  const wgPeers = [{ public_key: 'DIFFERENTkeybbbbbbbbbbbbbbbbbbbbbbbbbbbbbb=', allowed_ips: ['10.147.21.2/32'], online: true }];
  const { known, unknown } = classifyMembers({ wgPeers, ztMembers: [], devices });
  ok(known.length === 0 && unknown.length === 1, 'same address on a different key is treated as unknown, not known');
}

// ---- enrollable ----
ok(enrollable([{ mgmt_address: '10.0.0.1' }, { mgmt_address: null }]).length === 1, 'only candidates with an address are enrollable');

// ---- orderedCredentials ----
{
  const c = orderedCredentials([
    { username: 'root', password: 'a' },
    { username: '', password: 'b' },                 // blank user -> root
    { username: 'root', password: 'a' },             // dup
    { username: 'admin', password: '' },             // no password -> dropped
    { password: 'c' },                               // user defaults to root
  ]);
  ok(c.length === 3, 'blanks dropped, duplicates removed');
  ok(c[1].username === 'root' && c[1].password === 'b', 'empty username becomes root, order preserved');
  ok(!c.some(x => x.password === ''), 'an empty password is never a credential to try');
}

// ---- isAuthFailure: the safety line ----
ok(isAuthFailure('Permission denied (password)'), 'ssh permission denied is an auth failure');
ok(isAuthFailure({ code: 'AUTH', message: 'invalid password' }), 'invalid password is an auth failure');
ok(isAuthFailure('HTTP 401 Unauthorized'), '401 is an auth failure');
ok(!isAuthFailure('connect ETIMEDOUT 10.0.0.1:22'), 'a timeout is NOT an auth failure');
ok(!isAuthFailure('connect ECONNREFUSED'), 'connection refused is NOT an auth failure');
ok(!isAuthFailure('host unreachable'), 'unreachable is NOT an auth failure');
ok(!isAuthFailure(''), 'an empty error is not treated as an auth failure');

// ---- attemptCredentials ----
{
  const creds = [{ username: 'root', password: 'wrong1' }, { username: 'root', password: 'right' }, { username: 'root', password: 'wrong2' }];
  let calls = 0;
  const probe = async (cred) => { calls++; if (cred.password === 'right') return { ok: true, identity: { serial: 'S1', mac: 'aa:bb' } }; const e = new Error('permission denied'); throw e; };
  const r = await attemptCredentials(creds, probe);
  ok(r.ok && r.credential.password === 'right' && r.tried === 2, 'stops at the first credential that authenticates');
  ok(calls === 2, 'does not try credentials after a success');
}
{
  // Offline box: must stop immediately, not grind through the list.
  const creds = [{ username: 'root', password: 'a' }, { username: 'root', password: 'b' }, { username: 'root', password: 'c' }];
  let calls = 0;
  const probe = async () => { calls++; const e = new Error('connect ETIMEDOUT'); throw e; };
  const r = await attemptCredentials(creds, probe);
  ok(!r.ok && r.reason === 'unreachable' && calls === 1, 'an unreachable device stops after one attempt, not three');
}
{
  const creds = [{ username: 'root', password: 'a' }, { username: 'root', password: 'b' }];
  const r = await attemptCredentials(creds, async () => { throw new Error('auth failed'); });
  ok(!r.ok && r.reason === 'no-credential-matched' && r.tried === 2, 'tries every credential before giving up on auth');
}
{
  const r = await attemptCredentials([], async () => ({ ok: true }));
  ok(!r.ok && r.reason === 'no-credentials', 'no credentials configured is reported distinctly');
}

// ---- enrollmentRecord ----
{
  const cand = { overlay: 'WireGuard', wg_public_key: 'K=', mgmt_address: '10.147.21.9', online: true };
  const rec = enrollmentRecord(cand, { hostname: 'bench', serial: 's9', mac: 'aa:bb:cc:dd:ee:ff', model: 'GL-XE3000', platform: 'openwrt' }, { username: 'root', password: 'secret' });
  ok(rec.status === 'Discovered' && rec.assigned_type === null, 'filed as unassigned/Discovered');
  ok(rec.mgmt_overlay === 'WireGuard' && rec.mgmt_address === '10.147.21.9' && rec.wg_public_key === 'K=', 'overlay identity and address carried for re-lookup and reachability');
  ok(rec.mac === 'AA:BB:CC:DD:EE:FF' && rec.serial === 's9' && rec.platform === 'openwrt', 'identity fields populated');
  ok(rec.admin_username === 'root' && rec.admin_password === 'secret', 'the working credential is carried through for the caller to store');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
