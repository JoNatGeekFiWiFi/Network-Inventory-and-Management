// Router connections must outlive the gap between polls.
//
// RouterOS books a `/user active` entry per REST connection and keeps it after the client hangs up.
// A client that connects per request therefore leaks one permanent session per request, and the
// device will not let anyone remove those rows afterwards (`/user active remove` answers
// `action failed (6)`). So the socket policy is the whole fix, and it is worth asserting directly
// rather than inferring from behaviour against live hardware.
import { agentOptions, survivesPollGap, agentFor, IDLE_TIMEOUT_MS, destroyRouterAgents } from '../lib/routersocket.js';
import http from 'node:http';
import https from 'node:https';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m, c ? '' : (x ?? '')); };

const POLL_MS = 60000; // domains/network.js sampleTick interval

const o = agentOptions();
ok(o.keepAlive === true, 'the router agent keeps connections alive at all');
ok(o.keepAliveTimeout > POLL_MS, `the idle timeout (${o.keepAliveTimeout}ms) outlives the ${POLL_MS}ms poll gap`);
ok(IDLE_TIMEOUT_MS === o.keepAliveTimeout, 'the exported idle timeout is the one the agent actually uses');

// The regression that caused this: Node closes an idle keep-alive socket long before a 60s poll.
const defaultish = new http.Agent({ keepAlive: true });
ok(!survivesPollGap(defaultish), 'a default keep-alive agent does NOT survive a poll gap (the original bug)');
ok(survivesPollGap(new http.Agent(agentOptions())), 'the router agent does survive a poll gap');
defaultish.destroy();

ok(agentFor(https) instanceof https.Agent, 'https requests get the https agent');
ok(agentFor(http) instanceof http.Agent, 'http requests get the http agent');
ok(agentFor(https) !== agentFor(http), 'the two schemes do not share one pool');
ok(agentFor(http) === agentFor(http), 'the same scheme reuses one pool, so sockets are actually shared');

// reqJson retries https then http; both halves must carry a persistent agent or the fallback
// silently reintroduces a connection per request.
ok(survivesPollGap(agentFor(http)), 'the http fallback path is persistent too');
ok(survivesPollGap(agentFor(https)), 'the https path is persistent too');

// A finite socket ceiling keeps a large fleet from holding an unbounded number of sockets open.
ok(Number.isFinite(o.maxSockets) && o.maxSockets >= 1, 'the pool is bounded rather than unlimited');

// survivesPollGap must not claim success for a missing or malformed agent.
ok(!survivesPollGap(null), 'no agent is not treated as persistent');
ok(!survivesPollGap({ keepAlive: false, keepAliveTimeout: 1e9 }), 'keepAlive:false is not persistent');

destroyRouterAgents();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
