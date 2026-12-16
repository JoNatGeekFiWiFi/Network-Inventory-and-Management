// One long-lived socket per router, instead of one connection per request.
//
// RouterOS records an entry in `/user active` for every REST connection it accepts, and does not
// remove that entry when the client closes the socket. The entry only ages out with the login's
// inactivity timeout, which on a factory user is `none` — so it never ages out at all. A client that
// opens a connection per poll therefore leaves one permanent session behind per request.
//
// That is not theoretical. Device #8 (`10.241.27.215`, RouterOS 7.24.2) accumulated over 1,430
// `rest-api` entries against a single live TCP connection: everything the platform had ever done to
// it, kept forever. RouterOS refuses to delete these rows — `/user active remove` and REST
// `DELETE /rest/user/active/*N` both answer `action failed (6)` — so they cannot be reaped afterwards.
// The only place to limit it is before the connection is made.
//
// These agents raise our side's idle timeout above the sampler's 60-second interval, so a socket is
// offered for reuse across polls.
//
// HOW MUCH THIS MATTERS — less than it first appeared, and the honest numbers matter:
//
//  * The leak is real but slow: measured repeatedly at roughly one new entry per 5-10 minutes on a
//    device polled once a minute, not one per request.
//  * The router closes an idle REST socket after about 40s, which is before the next 60s poll, so
//    the socket is usually gone and the poll reconnects anyway. Raising only our side cannot help
//    against a peer that hangs up first.
//  * It does NOT block management. With 1,430+ stale entries and `max-sessions=20` on `www`, a
//    burst of 60 simultaneous connections all returned 200, and the device stayed healthy
//    (856MB free, 16% CPU, 9h uptime). Stale `rest-api` rows do not consume the `max-sessions`
//    budget that new connections need, so the earlier fear of refused logins was wrong.
//
// So treat this as hygiene rather than an outage risk: it cuts connection churn and keeps the active
// table from growing without limit. It is not a fix for a management lockout, because there is no
// lockout to fix. What would actually bound the table is shortening the login's inactivity timeout;
// `inactivity-policy` rejects every value on 7.24.2, and `inactivity-timeout` is accepted but has no
// effect while the policy is `none`.
import http from 'node:http';
import https from 'node:https';

/** Idle time a socket is kept before Node closes it. Must exceed the 60s sampler interval. */
export const IDLE_TIMEOUT_MS = 180000;

/** Rebuild a router connection profile. Exported so a test can assert the policy, not the sockets. */
export function agentOptions() {
  return { keepAlive: true, maxSockets: 8, keepAliveMsecs: 10000, keepAliveTimeout: IDLE_TIMEOUT_MS };
}

export const ROUTER_HTTP_AGENT = new http.Agent(agentOptions());
export const ROUTER_HTTPS_AGENT = new https.Agent(agentOptions());

/**
 * The agent to use for a given module. Callers pass `https` or `http` and get the matching
 * persistent agent, so a transport never silently falls back to a per-request connection.
 */
export function agentFor(mod) {
  return mod === https ? ROUTER_HTTPS_AGENT : ROUTER_HTTP_AGENT;
}

/**
 * Is this socket going to outlive a poll gap? Returns false when the agent would close the
 * connection between polls, which is the condition that leaks a session per request.
 *
 * Node keeps this on `agent.options`; `agent.keepAliveTimeout` is undefined even when set, so
 * reading the instance property alone would silently report every agent as not persistent.
 */
export function survivesPollGap(agent, pollIntervalMs = 60000) {
  if (!agent || !agent.keepAlive) return false;
  const idle = agent.keepAliveTimeout ?? agent.options?.keepAliveTimeout;
  return Number(idle) > pollIntervalMs;
}

/** Release both pools. Used by tests and by a clean shutdown. */
export function destroyRouterAgents() {
  ROUTER_HTTP_AGENT.destroy();
  ROUTER_HTTPS_AGENT.destroy();
}
