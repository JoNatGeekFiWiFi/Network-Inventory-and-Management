// Server-side enrollment: take a device found on our overlay and finish setting it up.
//
// The sequence is fixed and each step must succeed before the next one runs:
//
//   identify  ->  authenticate  ->  install management key  ->  verify KEY login  ->  file inventory
//
// The last two are the ones that matter. A device is filed only after the management key has been
// shown to work on a connection that used no password at all. Installing a key and assuming it
// worked is how you end up with a device that looks enrolled, cannot be reached when the password
// is next rotated, and needs a site visit to recover.
//
// Everything here is written against injected dependencies so it can be exercised without a live
// router: `attempt` performs one SSH login, `probe` identifies the platform, `keyInstall` writes
// the public key, and `file` records the inventory row.
import { tryCredentials, platformPlan, verifyEnrollment, enrollmentRecord, OUTCOME } from './discovery-enroll.js';

/** Map a raw sshAttempt() result onto the credential-cycling outcomes. */
export function outcomeOf(result) {
  if (!result) return OUTCOME.ERROR;
  if (result.ok) return OUTCOME.OK;
  const err = String(result.error || result.stderr || '').toLowerCase();
  // RouterOS and dropbear both phrase this differently; match both rather than guess one.
  if (/too many|maximum.*attempt|locked|denied by policy|authentication disabled/.test(err)) return OUTCOME.LOCKED;
  if (result.unreachable || /timed out|no response|econnrefused|econnreset|network|unreachable/.test(err)) return OUTCOME.UNREACHABLE;
  if (result.authFailed || /auth|password|publickey/.test(err)) return OUTCOME.REJECTED;
  return OUTCOME.ERROR;
}

/**
 * Authenticate one device against the credential list.
 *
 * Returns { outcome, cred, tried }. `cred` is the full credential including its plaintext password
 * ONLY so the caller can install a key and store it; it must never be logged or returned over HTTP.
 */
export async function authenticate(credentials, attempt) {
  return tryCredentials(credentials, async (cred) => outcomeOf(await attempt(cred)));
}

/**
 * Enroll a single candidate.
 *
 * deps:
 *   probe(host)                 -> { ok, platform }
 *   attempt(cred, host)         -> raw sshAttempt() result, ONE attempt, no fallback
 *   keyInstall(host, cred, pub) -> { ok, detail }   writes the management public key
 *   keyProbe(host, username)    -> boolean          fresh connection using the KEY ONLY
 *   file(record)                -> id               inserts the inventory row
 *   publicKey                   -> the management public key string
 */
export async function enrollCandidate(candidate, credentials, deps) {
  const host = candidate.address;
  const steps = [];
  const step = (name, ok, detail) => { steps.push({ step: name, ok: !!ok, detail: detail || '' }); return ok; };
  const fail = (outcome, detail) => ({ ok: false, outcome, steps, detail });

  // ---- 0. can we already get in with our own key? -----------------------------------------------
  //
  // Checked FIRST, before any password is offered, for two reasons measured on a real unit
  // (2026-12-15, RouterOS 7.24.2):
  //
  //   * RouterOS `/ip ssh` is often set to `password-authentication: yes-if-no-key`, and even when
  //     it is `yes`, a password login to a box that already holds our key HANGS rather than failing
  //     fast. A hang is indistinguishable from an unreachable device, so the whole sweep stalls.
  //   * Every unit we already manage has the key. Offering passwords to those is pointless work
  //     that risks a lockout for no benefit.
  //
  // So: if the key opens the door, use it and never touch the credential list.
  let keyUser = null;
  if (typeof deps.keyTry === 'function') {
    for (const u of deps.usernames || ['admin', 'root']) {
      if (await deps.keyTry(host, u).catch(() => false)) { keyUser = u; break; }
    }
  }
  if (keyUser) {
    step('authenticate', true, 'existing management key');
  }

  // ---- 1. what is it ---------------------------------------------------------------------------
  const probe = await deps.probe(host, keyUser ? { key: true, username: keyUser } : null).catch(() => null);
  const plan = platformPlan(probe);
  if (!step('identify platform', plan.ok, plan.ok ? plan.platform : plan.reason)) return fail('unidentified', plan.reason);

  // ---- 2. authenticate -------------------------------------------------------------------------
  // Order the list for this platform: a credential known to work on RouterOS is offered first to a
  // RouterOS box. Specifying the wrong platform's credential first costs a guaranteed failure from
  // the budget before the right one is even reached.
  if (keyUser) {
    // The key just opened a connection, so there is nothing to install and no reason to run an
    // install command at all. Measured: a `key-owner` based presence check reported "not present"
    // on a unit whose key demonstrably worked, because a key imported through a file does not
    // necessarily carry the comment we expect. The login IS the proof; the command is not.
    step('management key', true, 'already installed and working');
    const keyWorks = await deps.keyProbe(host, keyUser).catch(() => false);
    const verdict = verifyEnrollment({ keyWorks, platform: plan.platform });
    if (!step('verify key login', verdict.ok, verdict.ok ? 'key-only login succeeded' : verdict.reason))
      return fail('key-login-failed', verdict.reason);
    const rec = enrollmentRecord({ candidate, identity: probe.identity || null, platform: plan.platform, username: keyUser, password: null });
    const id = await deps.file(rec);
    step('add to inventory', !!id, 'device#' + id);
    const { admin_password, ...safe } = rec;
    return { ok: true, outcome: OUTCOME.OK, id, record: safe, steps, platform: plan.platform, username: keyUser, label: 'management-key' };
  }

  const ordered = [...credentials].sort((a, b) => {
    const sa = a.platform && a.platform !== plan.platform ? 1 : 0;
    const sb = b.platform && b.platform !== plan.platform ? 1 : 0;
    return sa - sb || (a.sort_order ?? 100) - (b.sort_order ?? 100);
  });
  const auth = await authenticate(ordered, (cred) => deps.attempt(cred, host));
  if (auth.outcome === OUTCOME.LOCKED) {
    step('authenticate', false, 'device reported too many failures; stopped immediately');
    return fail(OUTCOME.LOCKED, 'lockout — needs a person, not another attempt');
  }
  if (auth.outcome === OUTCOME.UNREACHABLE) {
    step('authenticate', false, 'device is not reachable on SSH');
    return fail(OUTCOME.UNREACHABLE, 'unreachable');
  }
  if (!step('authenticate', !!auth.cred, auth.cred ? `using ${auth.cred.label}` : `no credential worked (${auth.tried.length} tried)`))
    return fail(OUTCOME.REJECTED, 'no credential worked');

  // ---- 3. install the key ----------------------------------------------------------------------
  const install = await deps.keyInstall(host, auth.cred, deps.publicKey).catch(e => ({ ok: false, detail: e.message }));

  // ---- 4. prove the KEY works, on its own ------------------------------------------------------
  // Verification comes BEFORE judging the install, because the install command is the least
  // reliable part of this: it may report failure because the key was already present, or succeed
  // while writing something unusable. What actually matters is whether the key opens a connection,
  // so an install error is only fatal if the key genuinely does not work afterwards.
  const keyWorks = await deps.keyProbe(host, auth.cred.username).catch(() => false);
  const verdict = verifyEnrollment({ keyWorks, platform: plan.platform });
  if (!step('install management key', install.ok || keyWorks,
        keyWorks ? (install.ok ? install.detail : 'already present') : install.detail))
    return fail('key-install-failed', install.detail);
  if (!step('verify key login', verdict.ok, verdict.ok ? 'key-only login succeeded' : verdict.reason))
    return fail('key-login-failed', verdict.reason);

  // ---- 5. file it ------------------------------------------------------------------------------
  const record = enrollmentRecord({
    candidate, identity: probe.identity || null, platform: plan.platform,
    username: auth.cred.username, password: auth.cred.password,
  });
  const id = await deps.file(record);
  step('add to inventory', !!id, 'device#' + id);

  // The row handed to deps.file() carries the password so it can be stored, but the RESULT must
  // not: this object is audited and returned over HTTP, and a fleet password in either would be a
  // leak. Only the credential's label identifies what worked.
  const { admin_password, ...safeRecord } = record;
  return { ok: true, outcome: OUTCOME.OK, id, record: safeRecord, steps, platform: plan.platform, username: auth.cred.username, label: auth.cred.label };
}
