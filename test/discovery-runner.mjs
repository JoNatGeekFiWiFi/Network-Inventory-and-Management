// Enrollment runner: ordering, lockout handling, and proof-before-filing.
import { enrollCandidate, authenticate, outcomeOf } from '../lib/discovery-runner.js';
import { OUTCOME } from '../lib/discovery-enroll.js';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

const CAND = { overlay: 'ZeroTier', identity: 'abcdef0123', address: '10.241.9.9' };
const CREDS = [
  { label: 'wrt', username: 'root', password: 'p-wrt', platform: 'openwrt', sort_order: 1 },
  { label: 'mtk', username: 'admin', password: 'p-mtk', platform: 'routeros', sort_order: 2 },
];
const PUB = 'ssh-ed25519 AAAA test';

function makeDeps(over = {}) {
  const calls = { attempt: [], install: 0, keyProbe: 0 };
  const deps = {
    publicKey: PUB,
    probe: async () => ({ ok: true, platform: 'routeros', identity: { name: 'RB3011', serial: 'ABC123' } }),
    attempt: async (cred) => { calls.attempt.push(cred.label); return cred.label === 'mtk' ? { ok: true } : { authFailed: true, error: 'auth failed' }; },
    keyInstall: async () => { calls.install++; return { ok: true, detail: 'added' }; },
    keyProbe: async () => { calls.keyProbe++; return true; },
    file: async (rec) => { calls.record = rec; return 42; },
    ...over,
  };
  return { deps, calls };
}

// ---- outcome mapping --------------------------------------------------------------------------
{
  ok(outcomeOf({ ok: true }) === OUTCOME.OK, 'a successful login is OK');
  ok(outcomeOf({ authFailed: true, error: 'auth failed' }) === OUTCOME.REJECTED, 'an auth rejection advances');
  ok(outcomeOf({ error: 'Too many authentication failures' }) === OUTCOME.LOCKED, 'a lockout is detected and stops');
  ok(outcomeOf({ error: 'authentication denied by policy' }) === OUTCOME.LOCKED, 'a policy denial is a stop, not a retry');
  ok(outcomeOf({ unreachable: true }) === OUTCOME.UNREACHABLE, 'a dead host is unreachable');
  ok(outcomeOf({ error: 'No response within 8s' }) === OUTCOME.UNREACHABLE, 'a timeout is unreachable, not a bad password');
  ok(outcomeOf({ error: 'weird' }) === OUTCOME.ERROR, 'anything else fails safe');
  ok(outcomeOf(null) === OUTCOME.ERROR, 'a missing result fails safe');
}

// ---- happy path -------------------------------------------------------------------------------
{
  const { deps, calls } = makeDeps();
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(r.ok && r.id === 42, 'a device that authenticates is enrolled');
  ok(calls.attempt[0] === 'mtk', 'the RouterOS credential is offered FIRST to a RouterOS box', calls.attempt);
  ok(calls.install === 1 && calls.keyProbe === 1, 'key installed once, then proven');
  ok(calls.record.discovery_address === '10.241.9.9' && !('mgmt_address' in calls.record), 'filed with the observed address only');
  ok(r.steps.every(s => s.ok), 'every step is reported as passing');
}

// ---- the credential that matters most: a used password is not proof --------------------------
{
  const { deps, calls } = makeDeps({ keyProbe: async () => false });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!r.ok && r.outcome === 'key-login-failed', 'a device whose KEY does not work is NOT filed');
  ok(!calls.record, 'and no inventory row is written');
  ok(/password access untouched/.test(r.detail), 'the failure explains that the password path still works');
}

// ---- lockout must never be pushed through ----------------------------------------------------
{
  let attempts = 0;
  const { deps } = makeDeps({ attempt: async () => { attempts++; return { error: 'Too many authentication failures' }; } });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(attempts === 1, 'a lockout consumes exactly ONE attempt, not one per credential', attempts);
  ok(!r.ok && r.outcome === OUTCOME.LOCKED, 'and the device is abandoned with a clear reason');
}

// ---- unreachable costs one attempt, not five -------------------------------------------------
{
  let attempts = 0;
  const { deps } = makeDeps({ attempt: async () => { attempts++; return { unreachable: true }; } });
  const r = await enrollCandidate(CAND, [...CREDS, ...CREDS, ...CREDS], deps);
  ok(attempts === 1, 'an offline device is tried once, not once per credential', attempts);
  ok(r.outcome === OUTCOME.UNREACHABLE, 'and reported as unreachable rather than "wrong password"');
}

// ---- unsupported or unidentifiable platforms are refused -------------------------------------
{
  const { deps, calls } = makeDeps({ probe: async () => ({ ok: true, platform: 'ddwrt' }) });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!r.ok && calls.install === 0 && !calls.record, 'an unsupported platform is never touched');
}
{
  const { deps, calls } = makeDeps({ probe: async () => null });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!r.ok && calls.attempt.length === 0, 'a device that does not identify is not offered credentials at all');
}

// ---- no credential works ---------------------------------------------------------------------
{
  let tried = 0;
  const { deps, calls } = makeDeps({ attempt: async () => { tried++; return { authFailed: true, error: 'auth' }; } });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!r.ok && calls.install === 0 && !calls.record, 'an exhausted list installs nothing and files nothing');
  ok(tried === 2, 'every credential was offered exactly once', tried);
}

// ---- the management key is tried BEFORE any password -----------------------------------------
// Measured on RouterOS 7.24.2: a password login to a box that already holds our key HANGS rather
// than failing fast, which is indistinguishable from an unreachable device and stalls the sweep.
{
  let attempts = 0, keyTries = [];
  const { deps, calls } = makeDeps({
    keyTry: async (host, u) => { keyTries.push(u); return u === 'admin'; },
    probe: async () => ({ ok: true, platform: 'routeros', identity: { name: 'POP' } }),
    attempt: async () => { attempts++; return { ok: true }; },
  });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(r.ok && r.label === 'management-key', 'a device that accepts our key is enrolled with the key');
  ok(attempts === 0, 'and NO password is offered at all', attempts);
  ok(keyTries.join(',') === 'admin', 'the key is tried for admin first and stops there', keyTries);
  // The key opened a connection, so there is nothing to install. An install command run anyway is
  // pure risk: measured on a unit whose key demonstrably worked, a key-owner presence check
  // reported "not present" and an import would have been attempted for no reason.
  ok(calls.install === 0, 'no install command is run when the key already works', calls.install);
  ok(calls.keyProbe === 1, 'the key is still verified independently');
}
{
  // No key anywhere: fall through to the credential list, unchanged.
  let attempts = 0;
  const { deps } = makeDeps({ keyTry: async () => false, attempt: async () => { attempts++; return { ok: true }; } });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(r.ok && r.label === 'mtk' && attempts >= 1, 'without a key it falls back to the credential list');
}
{
  // A keyTry that throws must not abort enrollment.
  const { deps } = makeDeps({ keyTry: async () => { throw new Error('ssh blew up'); } });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(r.ok, 'a key probe that throws is treated as "no key", not as a failure');
}

// ---- a failed install does not fail the run if the key actually works -------------------------
{
  const { deps, calls } = makeDeps({
    keyTry: async () => false,
    keyInstall: async () => ({ ok: false, detail: 'key-owner check said absent' }),
  });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(r.ok, 'an install that reports failure is not fatal when the key login works', r.detail);
  const inst = r.steps.find(s => s.step === 'install management key');
  ok(inst.ok && /already present/.test(inst.detail), 'and the step explains that it was already there', inst.detail);
}
{
  const { deps, calls } = makeDeps({ keyTry: async () => false, keyProbe: async () => false, keyInstall: async () => ({ ok: false, detail: 'boom' }) });
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!r.ok && !calls.record, 'but a failed install AND a failed key login still files nothing');
}

// ---- the result must not leak a password -----------------------------------------------------
{
  const { deps } = makeDeps();
  const r = await enrollCandidate(CAND, CREDS, deps);
  ok(!JSON.stringify(r).includes('p-mtk'), 'the enrollment result carries no password');
  ok(JSON.stringify(r).includes('mtk'), 'but does name which credential succeeded, for the audit trail');
}

// ---- the probe contract -----------------------------------------------------------------------
// The runner calls deps.probe(...).catch(). A caller that already identified the device and wants to
// short-circuit the probe will naturally return the cached result directly — and if that is a plain
// object rather than a promise, this throws. Measured on a live sweep: every device that DID
// identify crashed this way, so the only units that could have enrolled were the ones that failed.
{
  let threw = null;
  const { deps } = makeDeps({ probe: async () => ({ ok: true, platform: 'routeros', identity: {} }) });
  try { await enrollCandidate(CAND, CREDS, deps); } catch (e) { threw = e; }
  ok(threw === null, 'an async probe that returns a cached identity works', threw && threw.message);
}
{
  // The specific shape that broke: a non-promise return from probe().
  const { deps } = makeDeps({ probe: () => ({ ok: true, platform: 'routeros', identity: {} }) });
  let err = null;
  try { await enrollCandidate(CAND, CREDS, deps); } catch (e) { err = e; }
  ok(err !== null, 'a NON-async probe is caught here rather than in production', 'this is why probe must be async');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
