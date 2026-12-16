// Enrollment policy: the rules that keep automated login from locking us out of our own fleet.
import { tryCredentials, shouldTryNext, platformPlan, verifyEnrollment, enrollmentRecord, matchExisting, parseOpenWrtIdentity, parseRouterOSIdentity, OPENWRT_ID_PROBE, OUTCOME }
  from '../lib/discovery-enroll.js';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

const C = [
  { username: 'admin', password: 'p1', label: 'fleet-1' },
  { username: 'admin', password: 'p2', label: 'fleet-2' },
  { username: 'admin', password: 'p3', label: 'fleet-3' },
];

// ---- the happy path ---------------------------------------------------------------------------
{
  const r = await tryCredentials(C, () => OUTCOME.OK);
  ok(r.outcome === OUTCOME.OK && r.cred.label === 'fleet-1', 'stops at the first credential that works');
  ok(r.tried.length === 1, 'and does not try the rest', r.tried);
}

// ---- a rejection advances, and only a rejection ------------------------------------------------
{
  const seen = [];
  const r = await tryCredentials(C, c => { seen.push(c.label); return c.label === 'fleet-3' ? OUTCOME.OK : OUTCOME.REJECTED; });
  ok(r.cred?.label === 'fleet-3' && seen.length === 3, 'a wrong password advances to the next credential');
  ok(shouldTryNext(OUTCOME.REJECTED), 'rejection is the ONLY outcome that continues');
  for (const o of [OUTCOME.OK, OUTCOME.UNREACHABLE, OUTCOME.LOCKED, OUTCOME.ERROR])
    ok(!shouldTryNext(o), `${o} stops the sweep`);
}

// ---- lockout safety: the rule that protects the account ----------------------------------------
{
  let calls = 0;
  const r = await tryCredentials(C, () => { calls++; return OUTCOME.LOCKED; });
  ok(calls === 1 && r.outcome === OUTCOME.LOCKED, 'a lockout stops after ONE attempt, never grinding the list');
}
{
  let calls = 0;
  const r = await tryCredentials(C, () => { calls++; return OUTCOME.UNREACHABLE; });
  ok(calls === 1 && r.outcome === OUTCOME.UNREACHABLE, 'an unreachable device costs one attempt, not one per credential');
}
{
  let calls = 0;
  await tryCredentials(C, () => { calls++; return OUTCOME.ERROR; });
  ok(calls === 1, 'an unexpected transport error fails safe instead of continuing');
}

// ---- exhausted list ---------------------------------------------------------------------------
{
  const r = await tryCredentials(C, () => OUTCOME.REJECTED);
  ok(r.outcome === OUTCOME.REJECTED && r.cred === null && r.tried.length === 3, 'a fully rejected list reports no credential');
  ok((await tryCredentials([], () => OUTCOME.OK)).outcome === OUTCOME.REJECTED, 'an empty list is a rejection, not a crash');
  ok((await tryCredentials(null, () => OUTCOME.OK)).outcome === OUTCOME.REJECTED, 'a missing list is a rejection, not a crash');
}

// ---- a credential with no password can never work ---------------------------------------------
{
  let calls = 0;
  const r = await tryCredentials([{ username: 'admin', password: '' }, { username: 'admin', password: 'p2', label: 'ok' }],
    () => { calls++; return OUTCOME.OK; });
  ok(calls === 1 && r.cred.label === 'ok', 'a blank password is skipped rather than spent as a failure');
}

// ---- no secret escapes ------------------------------------------------------------------------
{
  const r = await tryCredentials(C, () => OUTCOME.REJECTED);
  ok(!JSON.stringify(r).includes('p1'), 'no password appears in the result object');
}

// ---- platform gate ----------------------------------------------------------------------------
{
  ok(platformPlan({ ok: true, platform: 'routeros' }).ok, 'MikroTik is enrollable');
  ok(platformPlan({ ok: true, platform: 'openwrt' }).ok, 'OpenWrt is enrollable');
  ok(!platformPlan({ ok: true, platform: 'ddwrt' }).ok, 'an unsupported platform is refused, not half-enrolled');
  ok(!platformPlan(null).ok, 'an unidentified device is refused');
}

// ---- enrollment is proven, not assumed ---------------------------------------------------------
{
  ok(verifyEnrollment({ platform: 'routeros', keyWorks: true }).ok, 'key login proves enrollment');
  const bad = verifyEnrollment({ platform: 'openwrt', keyWorks: false });
  ok(!bad.ok && /password access untouched/.test(bad.reason),
    'a failed key login reports that the password path is intact, so the unit is not abandoned');
  ok(!verifyEnrollment({ platform: null, keyWorks: false }).ok, 'no platform means no enrollment');
}

// ---- the inventory row must not become a live target ------------------------------------------
{
  const rec = enrollmentRecord({
    candidate: { overlay: 'ZeroTier', identity: 'abcdef0123', address: '10.241.9.9' },
    identity: { name: 'Bench Unit', serial: 'GL-123456789' },
    platform: 'openwrt', username: 'root', password: 'pw',
  });
  ok(!('mgmt_address' in rec), 'the delivered row has NO mgmt_address, so it cannot be polled by accident');
  ok(rec.discovery_address === '10.241.9.9', 'the observed address is recorded separately');
  ok(rec.discovery_ref === 'ZeroTier:abcdef0123', 'identity links the row so a re-sweep updates rather than duplicates');
  ok(rec.status === 'In stock' && rec.online === 0, 'it lands as unassigned stock, not as a live deployed device');
  ok(rec.platform === 'openwrt' && rec.serial === 'GL-123456789', 'it keeps what the device reported about itself');
}
{
  const rec = enrollmentRecord({ candidate: { overlay: 'WireGuard', identity: 'k', address: '10.0.0.5' }, identity: null, platform: 'routeros' });
  ok(/MikroTik/.test(rec.name) && rec.serial === null, 'an unidentified device still gets a usable placeholder name');
}


// ---- do not duplicate the existing fleet ------------------------------------------------------
// Every device that predates this feature has no discovery_ref, so matching on the ref alone would
// create a second row for the same router.
{
  const CAND = { overlay: 'ZeroTier', identity: 'abcdef0123', address: '10.241.9.9' };
  const rows = [
    { id: 8, zt_node_id: 'abcdef0123', mgmt_address: '10.241.9.9' },   // pre-existing, no ref
    { id: 74, discovery_ref: 'WireGuard:k1', wg_public_key: 'k1' },
  ];
  ok(matchExisting({ devices: rows, candidate: CAND })?.id === 8, 'a device already in inventory matches by overlay identity');
  ok(matchExisting({ devices: rows, candidate: CAND }).kind === 'identity', 'and is reported as an identity match, not a refresh');
  ok(matchExisting({ devices: rows, candidate: { overlay: 'WireGuard', identity: 'k1', address: '10.0.0.1' } }).kind === 'ref',
     'a row this feature created is a ref match, safe to refresh');
  ok(matchExisting({ devices: rows, candidate: { overlay: 'ZeroTier', identity: 'ffffffff00', address: '10.241.9.9' } }).kind === 'address',
     'an unknown identity at a known address still matches, on the weakest grounds');
  ok(matchExisting({ devices: rows, candidate: { overlay: 'ZeroTier', identity: 'ffffffff00', address: '10.241.9.250' } }) === null,
     'a genuinely new device matches nothing');
  ok(matchExisting({ devices: [], candidate: CAND }) === null, 'an empty inventory matches nothing');
  ok(matchExisting({ devices: null, candidate: CAND }) === null, 'a missing inventory is handled, not crashed');
  // Case must not decide identity: ZeroTier node ids come back upper-case from some API versions.
  ok(matchExisting({ devices: [{ id: 3, zt_node_id: 'ABCDEF0123' }], candidate: CAND })?.id === 3, 'node-id matching ignores case');
}

// RouterOS identity. The real stdout from a KEY-authenticated login, which carries no command echo —
// slicing off the first line unconditionally deleted the hostname and every enrolment was filed as
// the board name, "hAP".
{
  const noEcho = '  name: 6850-S-6th-Ave\n\n   routerboard: yes\n    board-name: hAP ax^2\n     model: C52iG-5HaxD2HaxD\n  serial-number: HE908HGDFFJ\n';
  const id = parseRouterOSIdentity(noEcho);
  ok(id.name === '6850-S-6th-Ave', 'without an echo, the real hostname is read, not the board name', JSON.stringify(id));
  ok(id.name !== 'hAP', 'board-name is never mistaken for the hostname (the bug this replaces)');
  ok(id.serial === 'HE908HGDFFJ', 'serial is read from the same output');

  // With an echo, the echoed command line must not be mistaken for data.
  const echoed = '/system/identity/print\n  name: 1717-Northern-POP\n  serial-number: HFA09FTN1PA\n';
  const e = parseRouterOSIdentity(echoed);
  ok(e.name === '1717-Northern-POP', 'an echoed command line is dropped, not parsed as the name', JSON.stringify(e));
  ok(e.serial === 'HFA09FTN1PA', 'serial survives the echoed form');

  ok(parseRouterOSIdentity('').name === null, 'empty output yields null');
  ok(parseRouterOSIdentity(null).name === null, 'missing output is tolerated');
  // A device with no identity name set: must not silently borrow the board name.
  const boardOnly = '  board-name: hAP ax^2\n  serial-number: XX1\n';
  ok(parseRouterOSIdentity(boardOnly).name === null, 'a missing hostname is null, never the board name');
}

// The OpenWrt identity probe output. Position-based parsing got this wrong in both directions: an
// empty model file shifted the hostname into the model slot, and the blank separator line used to
// be read as the hostname on every unit. Labels make both unambiguous.
{
  const raw = 'model=KAT-K500A\nname=Spark\n';
  const id = parseOpenWrtIdentity(raw);
  ok(id.model === 'KAT-K500A', 'OpenWrt model is read from its label');
  ok(id.name === 'Spark', 'OpenWrt hostname is read from its label', JSON.stringify(id));
  // The case that broke simple line-splitting: no /tmp/sysinfo/model at all.
  const noModel = parseOpenWrtIdentity('model=\nname=justhost\n');
  ok(noModel.name === 'justhost', 'an absent model does not shift the hostname into the model slot');
  ok(noModel.model === null, 'an absent model reports null rather than an empty string');
  ok(parseOpenWrtIdentity('').name === null, 'empty output yields null, not undefined');
  ok(parseOpenWrtIdentity(null).name === null, 'missing output is tolerated');
  ok(/printf/.test(OPENWRT_ID_PROBE) && /name=/.test(OPENWRT_ID_PROBE), 'the probe labels its two reads');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
