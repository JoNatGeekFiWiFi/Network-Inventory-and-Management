// Scheduled enrollment: once a day, try to finish setting up devices discovery has filed.
//
// Discovery and enrollment are separate jobs on purpose, and conflating them was a real bug: turning
// on auto-import filed 66 devices in one sweep and enrolled none of them, because the import path
// only reads overlay membership and writes an inventory row. Nothing in it opens SSH. So "auto-import
// is on" looked like automation while every row stayed platform=unknown with no address and no
// login — a fleet of placeholders that would never be managed.
//
// This runs the other half. It is deliberately slower and more careful than the import sweep:
//
//   * ONCE A DAY. Each unit gets at most one pass per day. Enrollment types a password at a device,
//     and a tighter loop buys nothing: a unit that failed today will fail again in an hour.
//   * SEQUENTIAL, NEVER PARALLEL. Dozens of simultaneous SSH logins from one address look exactly
//     like the thing fail2ban exists to stop, and a single slow unit must not starve the rest.
//   * BOUNDED. A per-sweep device cap and a wall-clock budget, so a fleet full of unreachable units
//     cannot turn one tick into an hour of timeouts.
//   * A LOCKOUT ENDS THE SWEEP, NOT JUST THE DEVICE. If a device reports too many failures, the
//     credential causing it is being sprayed across the fleet; stopping is the only safe response.
//   * UNREACHABLE IS CHEAP. A device with no SSH is skipped after one attempt, and remembered so a
//     later device in the same sweep does not pay for it again.
//
// The enrollment rules themselves (one pass, no retry loop, key login is the proof) live in
// discovery-runner.js and are not re-implemented here.

import { OUTCOME } from './discovery-enroll.js';

/** How often a sweep may run. */
export const SWEEP_INTERVAL_MS = 24 * 3600 * 1000;

/** Devices one sweep will attempt. Bounds the wall-clock cost of a fleet full of dead units. */
export const MAX_PER_SWEEP = 40;

/** Wall-clock ceiling for one sweep, including every SSH timeout it hits. */
export const SWEEP_BUDGET_MS = 30 * 60 * 1000;

/**
 * Is a sweep due?
 *
 * A missing or unparseable timestamp means "never run", which is due — the alternative is a feature
 * that silently does nothing because a settings row was lost.
 */
export function sweepDue(lastRunAt, nowMs, intervalMs = SWEEP_INTERVAL_MS) {
  if (!lastRunAt) return true;
  const t = Date.parse(lastRunAt);
  if (!Number.isFinite(t)) return true;
  return (nowMs - t) >= intervalMs;
}

/**
 * Which inventory rows should the sweep try to enroll?
 *
 * Only rows discovery created and nobody has touched: a device a person has since assigned to a site
 * or moved out of "In stock" is already being managed deliberately, and quietly installing a key on
 * it is not this job's decision.
 */
export function selectCandidates(devices) {
  return (devices || []).filter(d =>
    d && d.discovery_ref &&
    !d.archived_at &&
    d.status === 'In stock' &&
    !d.assigned_site_id && !d.assigned_pop_id &&
    // Without an address there is nothing to connect to; the import sweep is what fills this in.
    typeof d.discovery_address === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(d.discovery_address));
}

/**
 * Run one sweep, sequentially, within budget.
 *
 * `enroll(candidate)` resolves to the enrollCandidate() result for that device. Whatever it throws
 * or returns, one device must not stop the sweep or corrupt the summary — this runs unattended.
 *
 * Returns { attempted, enrolled, failed, skipped, results, stoppedBy }.
 *   stoppedBy: null | 'budget' | 'lockout' — why the sweep ended before the list did.
 */
export async function runSweep({ candidates, enroll, now = () => Date.now(), maxDevices = MAX_PER_SWEEP, budgetMs = SWEEP_BUDGET_MS, log = () => {} }) {
  const startedAt = now();
  const list = (candidates || []).slice(0, maxDevices);
  const results = [];
  let enrolled = 0, failed = 0, stoppedBy = null;

  for (const d of list) {
    if (now() - startedAt > budgetMs) { stoppedBy = 'budget'; break; }

    let out;
    try {
      out = await enroll(d);
    } catch (e) {
      // A crash in one device's enrollment is that device's problem. Recorded, then continue.
      out = { ok: false, outcome: 'error', detail: String(e && e.message || e).slice(0, 200) };
    }

    const ok = !!(out && out.ok);
    if (ok) enrolled++; else failed++;
    results.push({
      id: d.id,
      address: d.discovery_address,
      ok,
      outcome: (out && out.outcome) || (ok ? 'ok' : 'error'),
      label: (out && out.label) || null,
      platform: (out && out.platform) || null,
      detail: (out && out.detail) || '',
      // Kept so an operator can see WHICH step failed without opening the audit log.
      steps: (out && out.steps) || [],
    });
    log(`discovery enroll: #${d.id} ${d.discovery_address} → ${ok ? 'enrolled' : ((out && out.outcome) || 'failed')}`);

    // A lockout means this credential is being rejected hard fleet-wide. Continuing would spray it.
    if (out && out.outcome === OUTCOME.LOCKED) { stoppedBy = 'lockout'; break; }
  }

  return {
    attempted: results.length,
    enrolled,
    failed,
    skipped: (candidates || []).length - list.length,
    results,
    stoppedBy,
  };
}
