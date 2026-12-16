// One long-lived socket per router, instead of one connection per request.
//
// RouterOS records an entry in `/user active` for every REST connection it accepts, and does not
// remove that entry when the client closes the socket. The entry only ages out with the login's
// inactivity timeout, which on a factory user is `none` — so it never ages out at all. A client that
// opens a connection per poll therefore leaves one permanent session behind per request.
//
// That is not theoretical. Device #8 (`10.241.27.215`, RouterOS 7.24.2) accumulated 1,419 `rest-api`
// entries against a single live TCP connection: everything the platform ever did to it, kept
// forever, with `max-sessions=20` on the `www` service counting those stale rows. The device's own
// resources were fine (855 MB free, 10% CPU); the cost is unbounded bookkeeping that a `max-sessions`
// limit can eventually turn into refused management. RouterOS refuses to delete these rows —
// `/user active remove` and REST `DELETE /rest/user/active/*N` both answer `action failed (6)` — so
// they cannot be reaped afterwards. The only place to fix it is before the connection is made.
//
// These agents raise our side's idle timeout above the sampler's 60-second interval, so a socket is
// offered for reuse across polls.
//
// IMPORTANT — this alone does not stop the leak. Measured on device #8: the ROUTER closes an idle
// REST socket after about 40 seconds, which is before the next 60-second poll arrives, so the socket
// is always gone and every poll still reconnects. Holding our half open longer cannot help against a
// peer that hangs up first. Verified live: with this deployed the unit still gained one session per
// five minutes.
//
// What the measurement does show is the shape of the real fix: with requests spaced closer together
// than the router's idle close (about 20s), the socket was still warm on 8 of 9 consecutive requests.
// Reuse only works when the gap between requests is shorter than the peer's idle timeout — so the
// poll cadence, not the client idle setting, is the control that matters.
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
