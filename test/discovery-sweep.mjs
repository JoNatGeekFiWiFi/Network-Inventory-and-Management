// Scheduled enrollment: the pacing and safety rules around the daily sweep.
//
// The enrollment rules themselves are tested in discovery-enroll.mjs. What is tested here is the
// scheduling layer, because the failure mode it exists to prevent is not a single bad login — it is
// a loop that hammers a fleet, or a "feature" that is switched on and quietly does nothing.
import { sweepDue, selectCandidates, runSweep, sshReachable, SWEEP_INTERVAL_MS, MAX_PER_SWEEP } from '../lib/discovery-sweep.js';
import { OUTCOME } from '../lib/discovery-enroll.js';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse('2026-12-15T12:00:00Z');

// ---- when is a sweep due ---------------------------------------------------------------------
ok(sweepDue(null, T0), 'a sweep has never run → it is due');
ok(sweepDue('', T0), 'an empty timestamp is treated as never, not as "just ran"');
ok(sweepDue('not-a-date', T0), 'a corrupt timestamp does not silently disable the job');
ok(sweepDue(new Date(T0 - DAY - 1000).toISOString(), T0), 'more than a day ago → due');
ok(!sweepDue(new Date(T0 - 1000).toISOString(), T0), 'a second ago → not due');
ok(!sweepDue(new Date(T0 - 12 * 3600 * 1000).toISOString(), T0), 'twelve hours ago → not due');
ok(sweepDue(new Date(T0 - SWEEP_INTERVAL_MS).toISOString(), T0), 'exactly the interval → due, not a dead band at the boundary');

// ---- what is a candidate ---------------------------------------------------------------------
const good = { id: 1, discovery_ref: 'ZeroTier:abc', discovery_address: '10.0.0.5', status: 'In stock' };
ok(selectCandidates([good]).length === 1, 'an untouched discovery row is a candidate');
ok(selectCandidates([{ ...good, status: 'Deployed' }]).length === 0, 'a deployed row is left alone — someone is managing it');
ok(selectCandidates([{ ...good, discovery_ref: null }]).length === 0, 'a hand-built inventory row is never enrolled');
ok(selectCandidates([{ ...good, archived_at: '2026-01-01' }]).length === 0, 'an archived device is not contacted');
ok(selectCandidates([{ ...good, assigned_site_id: 7 }]).length === 0, 'an assigned device is not re-enrolled');
ok(selectCandidates([{ ...good, assigned_pop_id: 3 }]).length === 0, 'an assigned-to-POP device is not re-enrolled');
ok(selectCandidates([{ ...good, discovery_address: '' }]).length === 0, 'no address → nothing to connect to');
// Already enrolled: filing sets platform, and filing only happens after the key login is proven.
ok(selectCandidates([{ ...good, platform: 'routeros' }]).length === 0, 'an already-enrolled device is not re-attempted');
ok(selectCandidates([{ ...good, platform: 'openwrt' }]).length === 0, 'an already-enrolled OpenWrt device is not re-attempted');
ok(selectCandidates([{ ...good, platform: 'unknown' }]).length === 1, 'platform=unknown means not yet enrolled, so it IS retried');
ok(selectCandidates([{ ...good, platform: '' }]).length === 1, 'a blank platform is treated as not yet enrolled');
ok(selectCandidates([{ ...good, platform: null }]).length === 1, 'a null platform is treated as not yet enrolled');
// The selector can only see columns the caller selected. A row shape without `platform` is what a
// query that forgot to select it hands over — and it silently made every finished device look
// unfinished, so the sweep re-did them and never reached the tail of the fleet.
{
  const { platform, ...noPlatformColumn } = { ...good, platform: 'routeros' };
  ok(selectCandidates([noPlatformColumn]).length === 1,
    'a row with no platform SELECTED looks unfinished — the caller must select it',
    'if this ever returns 0, the selector changed and the query no longer needs platform');
}
ok(selectCandidates([{ ...good, discovery_address: 'not-an-ip' }]).length === 0, 'a malformed address is skipped rather than dialled');
ok(selectCandidates([{ ...good, discovery_address: '10.0.0.5/32' }]).length === 0, 'a CIDR is not an address to dial');
ok(selectCandidates(null).length === 0, 'a missing list does not throw');

// ---- the sweep itself ------------------------------------------------------------------------
const cands = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, discovery_address: `10.0.0.${i + 1}`, discovery_ref: 'r', status: 'In stock' }));

{
  const seen = [];
  const r = await runSweep({
    candidates: cands(3),
    enroll: async (d) => { seen.push(d.id); return { ok: true, outcome: OUTCOME.OK, label: 'cred1' }; },
  });
  ok(r.attempted === 3 && r.enrolled === 3 && r.failed === 0, 'every candidate is attempted and counted', JSON.stringify(r));
  ok(seen.join(',') === '1,2,3', 'devices are enrolled strictly in order, never in parallel', seen.join(','));
  ok(r.stoppedBy === null, 'a sweep that finishes the list reports no early stop');
}

{
  // Sequential, not parallel: each enroll must be awaited before the next starts.
  let inFlight = 0, maxInFlight = 0;
  await runSweep({
    candidates: cands(5),
    enroll: async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise(r => setTimeout(r, 5)); inFlight--; return { ok: true, outcome: OUTCOME.OK }; },
  });
  ok(maxInFlight === 1, 'only one device is ever being enrolled at a time', 'max in flight = ' + maxInFlight);
}

{
  // A device that throws must not end the sweep or lose the rest.
  const r = await runSweep({
    candidates: cands(3),
    enroll: async (d) => {
      if (d.id === 2) throw new Error('boom');
      return { ok: true, outcome: OUTCOME.OK };
    },
  });
  ok(r.attempted === 3, 'a throwing device does not abort the sweep', JSON.stringify(r));
  ok(r.enrolled === 2 && r.failed === 1, 'one failure is counted without losing the successes');
  const bad = r.results.find(x => x.id === 2);
  ok(bad && bad.ok === false && /boom/.test(bad.detail), 'the thrown error is recorded against that device');
}

{
  // A lockout stops the whole sweep — that credential is being rejected hard across the fleet.
  const seen = [];
  const r = await runSweep({
    candidates: cands(5),
    enroll: async (d) => { seen.push(d.id); return { ok: false, outcome: OUTCOME.LOCKED, detail: 'too many failures' }; },
  });
  ok(r.stoppedBy === 'lockout', 'a lockout stops the sweep rather than continuing to the next device');
  ok(seen.length === 1, 'a lockout consumes exactly one attempt, not the whole list', 'attempted ' + seen.length);
}

{
  // Rejections are per-device: a wrong password on one unit is not a reason to stop.
  let n = 0;
  const r = await runSweep({
    candidates: cands(3),
    enroll: async () => { n++; return { ok: false, outcome: OUTCOME.REJECTED, detail: 'no credential worked' }; },
  });
  ok(n === 3 && r.stoppedBy === null, 'a plain rejection on one device does not stop the sweep');
}

{
  // The per-sweep cap must bound a fleet full of dead units.
  const r = await runSweep({ candidates: cands(MAX_PER_SWEEP + 25), enroll: async () => ({ ok: false, outcome: OUTCOME.UNREACHABLE }) });
  ok(r.attempted === MAX_PER_SWEEP, 'a sweep attempts at most the per-sweep cap', 'attempted ' + r.attempted);
  ok(r.skipped === 25, 'the remainder is reported as skipped, not silently dropped');
}

{
  // Wall-clock budget: stop starting new work once it is spent.
  let clock = T0;
  const r = await runSweep({
    candidates: cands(10),
    now: () => clock,
    budgetMs: 1000,
    enroll: async () => { clock += 600; return { ok: true, outcome: OUTCOME.OK }; },
  });
  ok(r.stoppedBy === 'budget', 'the sweep stops on budget rather than running until the list ends');
  ok(r.attempted < 10 && r.attempted >= 1, 'it does real work first, then stops', 'attempted ' + r.attempted);
}

{
  const r = await runSweep({ candidates: [], enroll: async () => { throw new Error('should not run'); } });
  ok(r.attempted === 0 && r.enrolled === 0 && r.stoppedBy === null, 'an empty list is a no-op');
}
{
  const r = await runSweep({ candidates: null, enroll: async () => ({ ok: true, outcome: OUTCOME.OK }) });
  ok(r.attempted === 0, 'a missing candidate list does not throw');
}

// Steps are carried through so an operator can see which stage failed without the audit log.
{
  const r = await runSweep({
    candidates: cands(1),
    enroll: async () => ({ ok: false, outcome: 'key-install-failed', steps: [{ step: 'install management key', ok: false, detail: 'denied' }] }),
  });
  ok(r.results[0].steps.length === 1 && r.results[0].steps[0].ok === false, 'failed step detail survives into the summary');
}

// ---- the reachability gate -------------------------------------------------------------------
// Measured on a real fleet: 39 of 66 discovered addresses had no SSH, and enrolling one of those
// costs ~48s of timeouts. Without this gate the sweep spent its whole budget on dead units and
// never reached a device that would have answered.
{
  const asked = [];
  const r = await runSweep({
    candidates: cands(4),
    reachable: async (d) => { asked.push(d.id); return d.id !== 1 && d.id !== 2; },  // 1 and 2 are dead
    enroll: async () => ({ ok: true, outcome: OUTCOME.OK }),
  });
  ok(asked.length === 4, 'every candidate is TCP-checked first', 'checked ' + asked.length);
  ok(r.unreachable === 2, 'dead addresses are counted as unreachable, not as enroll failures', 'unreachable=' + r.unreachable);
  ok(r.enrolled === 2 && r.failed === 0, 'unreachable addresses do not pollute the failure count');
  ok(r.results.filter(x => x.outcome === OUTCOME.UNREACHABLE).length === 2, 'each skipped address is recorded with a reason');
}
{
  // The gate must not swallow a real enrollment: reachable devices still get fully attempted.
  const enrolledIds = [];
  await runSweep({
    candidates: cands(3),
    reachable: async () => true,
    enroll: async (d) => { enrolledIds.push(d.id); return { ok: true, outcome: OUTCOME.OK }; },
  });
  ok(enrolledIds.length === 3, 'a reachable device is never skipped by the gate');
}
{
  // A probe that itself throws must be treated as unreachable, not crash the sweep.
  const r = await runSweep({
    candidates: cands(2),
    reachable: async () => { throw new Error('probe exploded'); },
    enroll: async () => { throw new Error('should not be reached'); },
  });
  ok(r.unreachable === 2 && r.attempted === 2, 'a throwing probe degrades to unreachable instead of crashing');
}
{
  // Optional: omitting the gate must still work (the manual path may not have it).
  const r = await runSweep({ candidates: cands(2), enroll: async () => ({ ok: true, outcome: OUTCOME.OK }) });
  ok(r.enrolled === 2, 'the gate is optional; a sweep without it still enrols everything');
}

// ---- the probe itself ------------------------------------------------------------------------
ok(await sshReachable('not-an-ip') === false, 'a malformed address is not dialled');
ok(await sshReachable('') === false, 'an empty address is not dialled');
ok(await sshReachable(null) === false, 'a missing address is not dialled');
// A closed port on loopback: must report false quickly rather than hanging the sweep.
{
  const started = Date.now();
  const up = await sshReachable('127.0.0.1', { port: 9, timeoutMs: 400 });
  ok(up === false, 'a closed port reports unreachable');
  ok(Date.now() - started < 3000, 'a closed port is rejected quickly, not by hanging', 'took ' + (Date.now() - started) + 'ms');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
