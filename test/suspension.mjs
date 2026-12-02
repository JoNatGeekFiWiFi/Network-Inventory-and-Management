// Suspension for nonpayment: the policy, the router rules, and the whole flow through the API.
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { standing, decide, splitInstallments, validateArrangement, installmentProgress, addDays, retryDue, retryAlert } from '../lib/suspension.js';
import {
  routerosPlan, routerosSuspend, routerosClear, routerosIsSuspended, gardenHosts, captiveIpFor,
  findOverlayZone, openwrtPlan, openwrtOurs, TAG, DEFAULT_GARDEN, enforceRouterOS, enforceOpenWrt, managementExemptions, hubEndpointIps
} from '../lib/suspendrouter.js';
import { inRange } from '../lib/ipam.js';

let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- policy ----
{
  const inv = (id, due, balance = 100, status = 'sent') => ({ id, due_date: due, balance, status });
  const T = '2026-09-24';
  let s = standing({ invoices: [inv(1, '2026-09-20')], today: T });
  ok(s.late && s.daysLate === 4 && s.suspendOn === '2026-09-30' && s.warnOn === '2026-09-27' && !s.due && !s.warn, '4 days late: suspends on day 10, warned on day 7');
  s = standing({ invoices: [inv(1, '2026-09-17')], today: T });
  ok(s.warn && !s.due, 'inside the warning window → warn');
  s = standing({ invoices: [inv(1, '2026-09-14')], today: T });
  ok(s.due && s.daysLate === 10, '10 days late → due for suspension');
  ok(standing({ invoices: [inv(1, '2026-09-01', 50, 'draft'), inv(2, '2026-09-01', 0, 'paid')], today: T }).balance === 0, 'drafts and paid invoices do not count');
  ok(standing({ invoices: [inv(1, '2026-09-10'), inv(2, '2026-08-20')], today: T }).overdueSince === '2026-08-20', 'the clock runs from the OLDEST unpaid invoice');
  ok(!standing({ invoices: [inv(1, '2026-09-01')], today: T, exempt: true }).due, 'exempt customers are never due');
  ok(!standing({ invoices: [inv(1, '2026-09-01')], today: T, holdUntil: '2026-09-30' }).due, 'a hold keeps them on until its date');
  ok(standing({ invoices: [inv(1, '2026-09-01')], today: T, holdUntil: '2026-09-20' }).due, 'and lapses after it');
  ok(standing({ invoices: [inv(1, '2026-09-10')], today: T, policy: { graceDays: 5 } }).due, 'grace is a setting');

  // Extension
  const ext = { kind: 'extension', extend_until: '2026-10-05', invoice_ids: [1] };
  s = standing({ invoices: [inv(1, '2026-09-01')], arrangement: ext, today: T });
  ok(!s.due && s.protectedBy === 'extension' && s.suspendOn === '2026-10-06', 'an extension moves the suspension date to the day after it ends');
  s = standing({ invoices: [inv(1, '2026-09-01')], arrangement: ext, today: '2026-10-06' });
  ok(s.due && s.arrangementBroken, 'and once it has passed unpaid, they are due');
  s = standing({ invoices: [inv(1, '2026-09-01'), inv(2, '2026-09-10')], arrangement: ext, today: T });
  ok(s.due, 'a NEW bill that falls due during an arrangement is judged on its own');

  // Installments
  const plan = { kind: 'installments', invoice_ids: [1], installments: [{ due_date: '2026-09-20', amount: 100 }, { due_date: '2026-10-20', amount: 100 }, { due_date: '2026-11-20', amount: 100 }] };
  s = standing({ invoices: [inv(1, '2026-09-01', 300)], arrangement: { ...plan, paid_since: 100 }, today: T });
  ok(!s.due && s.protectedBy === 'installments' && s.nextInstallment.due_date === '2026-10-20', 'first installment paid → protected, next one shown');
  s = standing({ invoices: [inv(1, '2026-09-01', 300)], arrangement: { ...plan, paid_since: 0 }, today: T });
  ok(s.due && s.arrangementBroken, 'first installment missed past its grace → plan broken, due');
  s = standing({ invoices: [inv(1, '2026-09-01', 300)], arrangement: { ...plan, paid_since: 0 }, today: '2026-09-22' });
  ok(!s.due, 'but not inside the plan grace');
  s = standing({ invoices: [inv(1, '2026-09-01', 50)], arrangement: { ...plan, paid_since: 250 }, today: '2026-10-25' });
  ok(!s.due && s.nextInstallment.covered === 50, 'paying ahead counts toward the next installment');
  s = standing({ invoices: [], arrangement: { ...plan, paid_since: 300 }, today: T });
  ok(s.arrangementDone, 'paid in full → the arrangement is done');
  ok(installmentProgress(plan.installments, 150).map(i => i.paid).join() === 'true,false,false', 'progress is derived from money paid');

  // Decisions
  ok(decide({ due: true }, {}) === 'suspend' && decide({ due: true }, {}, { auto: false }) === null, 'due → suspend, unless automatic is off');
  ok(decide({ due: false, warn: true, suspendOn: '2026-10-01' }, {}) === 'warn' && decide({ warn: true, suspendOn: '2026-10-01' }, { warnedFor: '2026-10-01' }) === null, 'warned once per suspension date');
  ok(decide({ due: false }, { suspended: true, suspendedBy: 'auto' }) === 'restore', 'an automatic suspension lifts itself');
  ok(decide({ due: false }, { suspended: true, suspendedBy: 'jon@x.example' }) === null, 'one a person made does not');

  const parts = splitInstallments(100, 3, '2026-10-01');
  ok(parts.map(p => p.amount).join() === '33.33,33.33,33.34' && parts[2].due_date === '2026-11-30', 'splitting is cent-exact, remainder on the last payment');
  ok(validateArrangement({ kind: 'installments', installments: [{ due_date: '2026-10-01', amount: 10 }] }, { today: T, balance: 100 }).error, 'a plan that does not cover the balance is refused');
  ok(validateArrangement({ kind: 'extension', extend_until: '2026-09-01' }, { today: T }).error, 'an extension in the past is refused');
  ok(addDays('2026-02-27', 3) === '2026-03-02', 'date arithmetic crosses months');

  // Retrying a router change that failed.
  const NOW = Date.parse('2026-12-02T12:00:00Z');
  const due = (want, attempts, minAgo, state = 'pending') => retryDue({ want, state, attempts, updatedAt: NOW - minAgo * 60000 }, NOW);
  ok(!due('normal', 1, 9) && due('normal', 1, 11), 'a failed router change is tried again after 10 minutes');
  ok(due('normal', 6, 11) && !due('normal', 7, 30) && due('normal', 7, 61), 'every 10 minutes for the first hour, then hourly');
  ok(due('normal', 500, 61), 'lifting a suspension never gives up — a customer who has paid must not stay cut off');
  ok(due('suspended', 71, 61) && !due('suspended', 72, 600), 'applying one stops after three days of trying');
  ok(!due('normal', 1, 600, 'applied') && !due('normal', 1, 600, 'deactivated') && !due('normal', 1, 600, 'skipped'), 'only pending changes are retried');
  ok(retryAlert({ want: 'normal', attempts: 3 }) === 'restore-stuck' && retryAlert({ want: 'normal', attempts: 2 }) === null && retryAlert({ want: 'normal', attempts: 4 }) === null,
    'staff are told once, on the third failed try to lift a suspension');
  ok(retryAlert({ want: 'suspended', attempts: 72 }) === 'suspend-gave-up' && retryAlert({ want: 'suspended', attempts: 3 }) === null, 'and once when applying one is given up');
}

// ---- RouterOS rules, against a pretend router ----
function fakeRouter({ lan = true, v6 = true, overlayInLan = false } = {}) {
  let n = 100;
  const menus = {
    '/rest/ip/firewall/filter': [{ '.id': '*1', chain: 'forward', action: 'passthrough', dynamic: 'true', comment: 'special dummy rule to show fasttrack counters' },
      { '.id': '*2', chain: 'forward', action: 'fasttrack-connection', 'connection-state': 'established,related' },
      { '.id': '*3', chain: 'forward', action: 'accept', 'connection-state': 'established,related', comment: 'defconf: accept established' },
      // An operator rule of the kind a suspension must not undo: customers kept off the management network.
      { '.id': '*8', chain: 'forward', 'in-interface-list': 'LAN', 'dst-address': '10.147.0.0/16', action: 'drop', comment: 'operator: customers stay off management' },
      { '.id': '*4', chain: 'input', action: 'accept' }],
    '/rest/ip/firewall/nat': [{ '.id': '*5', chain: 'srcnat', action: 'masquerade', comment: 'defconf: masquerade' }],
    '/rest/ip/firewall/address-list': [{ '.id': '*6', list: 'other', address: '1.1.1.1' }],
    '/rest/ipv6/firewall/filter': [{ '.id': '*7', chain: 'forward', action: 'accept' }],
    '/rest/ip/firewall/connection': [{ '.id': '*c1', 'src-address': '192.168.88.20:5000', 'dst-address': '142.250.1.1:443' },
      { '.id': '*c2', 'src-address': '10.147.21.1:50000', 'dst-address': '10.147.21.9:443' }],
    '/rest/interface/list': lan ? [{ name: 'LAN' }, { name: 'WAN' }] : [{ name: 'WAN' }],
    '/rest/interface/list/member': [{ '.id': '*m1', list: 'LAN', interface: 'bridge' }, { '.id': '*m2', list: 'WAN', interface: 'ether1' }]
      .concat(overlayInLan ? [{ '.id': '*m3', list: 'LAN', interface: 'zerotier1' }] : []),
    '/rest/ip/address': [{ '.id': '*a1', address: '192.168.88.1/24', network: '192.168.88.0', interface: 'bridge' },
      { '.id': '*a2', address: '192.168.0.2/24', network: '192.168.0.0', interface: 'ether1' },
      { '.id': '*a3', address: '10.147.21.9/24', network: '10.147.21.0', interface: 'zerotier1' }],
    '/rest/ip/arp': [{ '.id': '*r1', address: '192.168.88.5', 'mac-address': '4C:5E:0C:11:22:33', interface: 'bridge' },
      { '.id': '*r2', address: '192.168.88.20', 'mac-address': 'AA:AA:AA:00:00:01', interface: 'bridge' }]
  };
  if (!v6) delete menus['/rest/ipv6/firewall/filter'];
  const call = async (method, path, body) => {
    const base = Object.keys(menus).sort((a, b) => b.length - a.length).find(m => path === m || path.startsWith(m + '/'));
    if (!base) return { status: 404, body: '' };
    const list = menus[base];
    if (method === 'GET') return { status: 200, body: JSON.stringify(list) };
    if (method === 'PUT') {
      const { 'place-before': before, ...rest } = body;
      const item = { '.id': '*' + (n++).toString(16), ...rest };
      const at = before ? list.findIndex(x => x['.id'] === before) : -1;
      if (at >= 0) list.splice(at, 0, item); else list.push(item);
      return { status: 201, body: JSON.stringify(item) };
    }
    if (method === 'DELETE') {
      const id = decodeURIComponent(path.slice(base.length + 1));
      const i = list.findIndex(x => x['.id'] === id);
      if (i < 0) return { status: 404, body: '' };
      list.splice(i, 1); return { status: 204, body: '' };
    }
    return { status: 400, body: 'unsupported' };
  };
  return { call, menus };
}
{
  const plan = routerosPlan({ captiveIp: '10.147.21.1', captivePort: 3080, garden: gardenHosts('https://noc.example.com', '') });
  ok(plan.addressList[0].address === 'noc.example.com' && plan.addressList.some(a => a.address === 'checkout.stripe.com'), 'the garden is our own host plus Stripe');
  const r = fakeRouter();
  await routerosSuspend(r.call, plan, { protect: ['10.147.21.1', '10.147.21.9'] });
  const f = r.menus['/rest/ip/firewall/filter'];
  const firstReal = f.findIndex(x => x.dynamic !== 'true');
  ok(f[firstReal].comment === TAG && f[firstReal]['dst-address-list'] === 'netinv-garden', 'our rules go at the TOP of the forward chain, above fasttrack');
  ok(f.findIndex(x => x.comment === TAG && x.action === 'reject') < f.findIndex(x => x.action === 'fasttrack-connection'), 'the reject sits above fasttrack, so nothing slips past it');
  ok(f.filter(x => x.comment === TAG).every(x => x.chain === 'forward'), 'only the forward chain is touched — management traffic is untouched');
  const nat = r.menus['/rest/ip/firewall/nat'];
  const dn = nat.find(x => x.action === 'dst-nat'); ok(dn && dn.comment === TAG && dn['to-addresses'] === '10.147.21.1' && dn['dst-port'] === '80', 'web traffic is sent to the server over the overlay');
  ok(nat.findIndex(x => x.comment === TAG && x.action === 'masquerade') < nat.findIndex(x => x['.id'] === '*5'), 'our masquerade sits above the router\'s own');
  ok(nat.some(x => x.action === 'masquerade' && x.comment === TAG && x['dst-address'] === '10.147.21.1'), 'masqueraded as the router, so the server knows who is asking');
  ok(r.menus['/rest/ipv6/firewall/filter'].some(x => x.comment === TAG && x.action === 'reject'), 'IPv6 is blocked too');
  const conns = r.menus['/rest/ip/firewall/connection'];
  ok(!conns.some(c => c['.id'] === '*c1') && conns.some(c => c['.id'] === '*c2'), 'open customer connections are dropped; our management session is not');
  ok(await routerosIsSuspended(r.call), 'the router reports suspended');

  await routerosSuspend(r.call, plan, {});
  ok(f.filter(x => x.comment === TAG && x.action === 'reject').length === 1, 'suspending twice does not duplicate anything');

  const removed = await routerosClear(r.call);
  ok(removed > 0 && !Object.values(r.menus).flat().some(x => x.comment === TAG), 'restoring removes every item we added');
  ok(f.some(x => x['.id'] === '*2') && r.menus['/rest/ip/firewall/nat'].some(x => x['.id'] === '*5') && r.menus['/rest/ip/firewall/address-list'].some(x => x['.id'] === '*6'),
    'and nothing that was there before');
  ok(!(await routerosIsSuspended(r.call)), 'the router reports normal');

  let err = null; try { await routerosSuspend(fakeRouter({ lan: false }).call, plan); } catch (e) { err = e.message; }
  ok(/LAN/.test(err || ''), 'a router with no LAN interface list is refused rather than half-suspended');
  const nov6 = fakeRouter({ v6: false });
  await routerosSuspend(nov6.call, plan); ok(await routerosIsSuspended(nov6.call), 'a router without IPv6 still suspends');
}

// ---- RouterOS: a suspension cuts the customer off, never our management ----
// A first-match reading of a RouterOS chain: enough to ask "what happens to this packet?" instead
// of checking rule fields one by one. Chains end in accept, as RouterOS's do.
function rosVerdict(rules, lists, pkt, chain = 'forward') {
  const inList = (name, ip) => (lists[name] || []).some(a => a === ip || (a.includes('/') && !ip.includes(':') && inRange(a, ip)));
  const addr = (v, ip) => v.includes('/') ? (!ip.includes(':') && inRange(v, ip)) : v === ip;
  const m = (val, test) => val === undefined || (String(val).startsWith('!') ? !test(String(val).slice(1)) : test(String(val)));
  for (const r of rules) {
    if (r.chain !== chain || r.dynamic === 'true' || r.disabled === 'true') continue;
    if (!m(r['in-interface-list'], v => (pkt.inLists || []).includes(v))) continue;
    if (!m(r.protocol, v => v === pkt.proto)) continue;
    if (!m(r['dst-port'], v => v.split(',').includes(String(pkt.dport)))) continue;
    if (!m(r['src-address'], v => addr(v, pkt.src))) continue;
    if (!m(r['dst-address'], v => addr(v, pkt.dst))) continue;
    if (!m(r['src-address-list'], v => inList(v, pkt.src))) continue;
    if (!m(r['dst-address-list'], v => inList(v, pkt.dst))) continue;
    if (!m(r['src-mac-address'], v => v.toUpperCase() === String(pkt.mac || '').toUpperCase())) continue;
    if (!m(r['connection-state'], v => v.split(',').includes(pkt.state || 'new'))) continue;
    if (['passthrough', 'fasttrack-connection', 'log'].includes(r.action)) continue;
    return { action: r.action, rule: r };
  }
  return { action: 'accept', rule: null };
}
const listsOf = (r) => r.menus['/rest/ip/firewall/address-list'].reduce((o, e) => ((o[e.list] ||= []).push(e.address), o), {});
const blocked = (v) => v.action === 'reject' || v.action === 'drop';
const ours = (v) => !!(v.rule && v.rule.comment === TAG);
{
  const AP = '4c-5e-0c-11-22-33', ZT_SWITCH = 'b869f4aabbcc';          // inventory MACs, as typed
  const management = { networks: ['10.147.0.0/16'], endpoints: ['203.0.113.10'], equipmentMacs: [AP, ZT_SWITCH] };
  const suspendOpts = { suspend: true, captiveIp: '10.147.21.1', captivePort: 3080, garden: gardenHosts('https://noc.example.com', ''), protect: ['10.147.21.1', '10.147.21.9'], management };
  const r = fakeRouter();
  await enforceRouterOS(r.call, suspendOpts);
  const fw = (pkt) => rosVerdict(r.menus['/rest/ip/firewall/filter'], listsOf(r), pkt);
  const fw6 = (pkt) => rosVerdict(r.menus['/rest/ipv6/firewall/filter'], {}, pkt);
  const phone = { inLists: ['LAN'], src: '192.168.88.20', mac: 'AA:AA:AA:00:00:01' };
  const phone6 = { inLists: ['LAN'], src: 'fd00::20', mac: 'AA:AA:AA:00:00:01' };

  ok(blocked(fw({ ...phone, dst: '142.250.1.1', proto: 'tcp', dport: 443 })) && blocked(fw6({ ...phone6, dst: '2607:f8b0::1', proto: 'tcp', dport: 443 })), 'the suspended customer is cut off, IPv4 and IPv6');
  ok(!blocked(fw({ ...phone, dst: '8.8.8.8', proto: 'udp', dport: 53 })) && !blocked(fw({ ...phone, dst: '8.8.8.8', proto: 'tcp', dport: 53 })), 'the customer\'s DNS still works, UDP and TCP');
  ok(!blocked(fw6({ ...phone6, dst: '2001:4860:4860::8888', proto: 'udp', dport: 53 })) && !blocked(fw6({ ...phone6, dst: '2001:4860:4860::8888', proto: 'tcp', dport: 53 })), 'and over IPv6, UDP and TCP');

  const ap = { inLists: ['LAN'], src: '192.168.88.5', mac: '4C:5E:0C:11:22:33' };
  const sw = { inLists: ['LAN'], src: '192.168.88.6', mac: 'B8:69:F4:AA:BB:CC' };
  ok(!blocked(fw({ ...sw, dst: '104.194.8.134', proto: 'udp', dport: 9993 })), 'our ZeroTier switch behind the router keeps its tunnel');
  ok(!blocked(fw({ ...ap, dst: '198.51.100.7', proto: 'udp', dport: 51820 })), 'our WireGuard access point keeps its tunnel, whatever the endpoint');
  ok(!blocked(fw({ ...ap, dst: '1.1.1.1', proto: 'udp', dport: 53 })) && !blocked(fw({ ...sw, dst: '9.9.9.9', proto: 'tcp', dport: 53 })), 'and both keep DNS');
  ok(!blocked(fw({ ...ap, dst: '151.101.1.1', proto: 'tcp', dport: 443 })) && !blocked(fw6({ ...ap, src: 'fd00::5', dst: '2606:4700::1', proto: 'udp', dport: 9993 })), 'and everything else they do, IPv4 and IPv6');

  // Management that runs THROUGH the router: staff or the platform reaching a device on the LAN.
  const camera = { inLists: ['LAN'], src: '192.168.88.30', mac: 'AA:AA:AA:00:00:30' };
  const reply = fw({ ...camera, dst: '10.147.21.50', proto: 'tcp', dport: 51514, state: 'established' });
  ok(!blocked(reply) && !ours(reply), 'replies to a management session through the router are not cut');
  const noMac = { inLists: ['LAN'], src: '192.168.88.7', mac: 'AA:AA:AA:00:00:07' };   // an AP whose MAC is not in inventory
  ok(!blocked(fw({ ...noMac, dst: '203.0.113.10', proto: 'udp', dport: 51820 })), 'the WireGuard hub endpoint stays reachable even without a MAC on file');
  const probe = fw({ ...phone, dst: '10.147.21.9', proto: 'tcp', dport: 22 });
  ok(blocked(probe) && !ours(probe), 'a customer gets no new way onto the management network: the router\'s own rule still decides');

  // Overlay interface added to the LAN list (people do this to allow Winbox in).
  const r2 = fakeRouter({ overlayInLan: true });
  await enforceRouterOS(r2.call, suspendOpts);
  const staff = { inLists: ['LAN'], src: '10.147.21.50', dst: '192.168.88.30', proto: 'tcp', dport: 443 };
  ok(!blocked(rosVerdict(r2.menus['/rest/ip/firewall/filter'], listsOf(r2), staff)), 'with the overlay in the LAN list, management into the LAN is still not cut');

  // The web redirect to the payment page.
  const nat = (pkt) => rosVerdict(r.menus['/rest/ip/firewall/nat'], listsOf(r), pkt, 'dstnat');
  ok(nat({ ...phone, dst: '93.184.216.34', proto: 'tcp', dport: 80 }).action === 'dst-nat', 'the customer\'s web browsing goes to the payment page');
  ok(nat({ ...ap, dst: '93.184.216.34', proto: 'tcp', dport: 80 }).action !== 'dst-nat', 'our equipment\'s web requests are not redirected');
  ok(nat({ ...camera, dst: '10.147.21.60', proto: 'tcp', dport: 80 }).action !== 'dst-nat', 'nor is anything sent to the management network');

  // Open connections are cleared so the block bites now — only the customer's.
  const r3 = fakeRouter();
  r3.menus['/rest/ip/firewall/connection'] = [
    { '.id': '*k1', 'src-address': '192.168.88.20:5000', 'dst-address': '142.250.1.1:443' },     // customer video call
    { '.id': '*k2', 'src-address': '10.147.21.50:51514', 'dst-address': '192.168.88.30:443' },   // staff → a device on the LAN
    { '.id': '*k3', 'src-address': '10.147.21.50:51600', 'dst-address': '192.168.88.1:8291' },   // staff Winbox to the router's LAN address
    { '.id': '*k4', 'src-address': '192.168.88.5:51820', 'dst-address': '198.51.100.7:51820' },  // our AP's own WireGuard
    { '.id': '*k5', 'src-address': '192.168.0.2:9993', 'dst-address': '104.194.8.134:9993' },    // the router's own ZeroTier, WAN behind a modem
    { '.id': '*k6', 'src-address': '192.168.88.7:40000', 'dst-address': '10.147.21.1:443' }      // a LAN device talking to the platform
  ];
  await enforceRouterOS(r3.call, suspendOpts);
  const left = r3.menus['/rest/ip/firewall/connection'].map(c => c['.id']).join();
  ok(!left.includes('*k1'), 'the customer\'s open connections are cleared');
  ok(left.includes('*k2') && left.includes('*k3'), 'staff sessions over the management network are not');
  ok(left.includes('*k4') && left.includes('*k5'), 'nor are our equipment\'s tunnels or the router\'s own');
  ok(left.includes('*k6'), 'nor anything to the management network');
}

// ---- OpenWrt ----
{
  const interfaces = { interfaces: [{ name: 'br-lan', ips: ['192.168.1.1'] }, { name: 'ztabcdef', ips: ['10.241.5.7'] }],
    logical: [{ name: 'lan', device: 'br-lan', ipv4: ['192.168.1.1'] }, { name: 'zt', device: 'ztabcdef', ipv4: [] }] };
  const firewall = { cfg01: { '.type': 'zone', name: 'lan', network: ['lan'] }, cfg02: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6'] },
    cfg03: { '.type': 'zone', name: 'vpn', network: 'zt' }, netinv_susp_block: { '.type': 'rule' } };
  ok(findOverlayZone({ interfaces, firewall, mgmtAddress: '10.241.5.7' }) === 'vpn', 'the overlay zone is found from the kernel address and the UCI network');
  ok(findOverlayZone({ interfaces, firewall, mgmtAddress: '10.9.9.9' }) === null, 'no match → null, and the suspension reports why');
  const plan = openwrtPlan({ captiveIp: '10.241.0.1', captivePort: 3080, gardenIps: ['203.0.113.5'], overlayZone: 'vpn' });
  const names = plan.map(p => p.name);
  ok(names.indexOf('netinv_susp_garden') < names.indexOf('netinv_susp_block') && names.indexOf('netinv_susp_dns') < names.indexOf('netinv_susp_block'), 'allow rules come before the reject');
  ok(plan.find(p => p.type === 'redirect').values.dest_ip === '10.241.0.1' && plan.find(p => p.type === 'nat').values.target === 'MASQUERADE', 'HTTP is DNATed to the server and masqueraded');
  ok(plan.every(p => /^netinv_susp_/.test(p.name)) && openwrtOurs(firewall).join() === 'netinv_susp_block', 'every section is ours by name, so removal is exact');
}

// ---- OpenWrt: a suspension cuts the customer off, never our management ----
// A pretend OpenWrt driver: stages UCI sections, applies them, and remembers what went live.
function fakeOpenWrt({ overlayInLan = false, pending = [] } = {}) {
  const firewall = { cfg01: { '.type': 'zone', name: 'lan', network: overlayInLan ? ['lan', 'zt'] : ['lan'] },
    cfg02: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6'] } };
  if (!overlayInLan) firewall.cfg03 = { '.type': 'zone', name: 'vpn', network: 'zt' };
  const d = { staged: [], live: null, reverted: 0,
    async uciChanges() { return pending; },
    async uciGetAll() { return { ok: true, values: firewall }; },
    async uciDelete() { return { ok: true }; },
    async uciAdd(config, type, name, values) { d.staged.push({ type, name, values }); return { ok: true }; },
    async uciRevert() { d.reverted++; d.staged = []; return { ok: true }; },
    async interfaces() { return { interfaces: [{ name: 'br-lan', ips: ['192.168.1.1'] }, { name: 'ztabcdef', ips: ['10.147.30.7'] }],
      logical: [{ name: 'lan', device: 'br-lan', ipv4: ['192.168.1.1'] }, { name: 'zt', device: 'ztabcdef', ipv4: [] }] }; },
    async applyConfirmed() { d.live = d.staged.slice(); return { ok: true }; } };
  return d;
}
// First match over the rules we added for traffic from the LAN zone; past them, the zone's own policy.
// (fw4 accepts established/related traffic before any rule, so replies to management never reach these.)
const fam = (ip) => ip.includes(':') ? 'ipv6' : 'ipv4';
const list = (v) => [].concat(v ?? []).flatMap(x => String(x).split(/\s+/)).filter(Boolean);
function owRule(sections, pkt) {
  for (const { type, name, values: v } of sections) {
    if (type !== 'rule' || v.src !== 'lan') continue;
    if (v.family && v.family !== fam(pkt.dst)) continue;
    if (v.proto && !list(v.proto).includes(pkt.proto)) continue;
    if (v.dest_port && !list(v.dest_port).includes(String(pkt.dport))) continue;
    if (v.dest_ip && !list(v.dest_ip).some(c => c === pkt.dst || (c.includes('/') && !pkt.dst.includes(':') && inRange(c, pkt.dst)))) continue;
    if (v.src_mac && !list(v.src_mac).some(m => m.toUpperCase() === pkt.mac.toUpperCase())) continue;
    return { target: v.target, name };
  }
  return { target: 'zone policy', name: null };
}
function owRedirected(sections, pkt) {
  return sections.some(({ type, values: v }) => {
    if (type !== 'redirect' || v.src !== 'lan' || v.proto !== pkt.proto || String(v.src_dport) !== String(pkt.dport)) return false;
    const macs = list(v.src_mac), dips = list(v.src_dip);
    if (macs.some(m => m.startsWith('!') && m.slice(1).toUpperCase() === pkt.mac.toUpperCase())) return false;
    if (dips.some(c => c.startsWith('!') && inRange(c.slice(1), pkt.dst))) return false;
    return true;
  });
}
{
  const management = { networks: ['10.147.0.0/16'], endpoints: ['203.0.113.10'], equipmentMacs: ['4c-5e-0c-11-22-33', 'b869f4aabbcc'] };
  const opts = { suspend: true, mgmtAddress: '10.147.30.7', captiveIp: '10.147.21.1', captivePort: 3080, gardenIps: ['198.51.100.80'], management };
  const drv = fakeOpenWrt();
  await enforceOpenWrt(drv, opts);
  const fw = (pkt) => owRule(drv.live, pkt);
  const phone = { mac: 'AA:AA:AA:00:00:01' }, ap = { mac: '4C:5E:0C:11:22:33' }, sw = { mac: 'B8:69:F4:AA:BB:CC' }, noMac = { mac: 'AA:AA:AA:00:00:07' };

  ok(fw({ ...phone, dst: '142.250.1.1', proto: 'tcp', dport: 443 }).target === 'REJECT' && fw({ ...phone, dst: '2607:f8b0::1', proto: 'tcp', dport: 443 }).target === 'REJECT', 'OpenWrt: the suspended customer is cut off, IPv4 and IPv6');
  ok(['udp', 'tcp'].every(proto => fw({ ...phone, dst: '8.8.8.8', proto, dport: 53 }).target !== 'REJECT' && fw({ ...phone, dst: '2001:4860:4860::8888', proto, dport: 53 }).target !== 'REJECT'), 'OpenWrt: the customer\'s DNS still works, UDP and TCP, IPv4 and IPv6');
  ok(fw({ ...sw, dst: '104.194.8.134', proto: 'udp', dport: 9993 }).target === 'ACCEPT' && fw({ ...ap, dst: '198.51.100.7', proto: 'udp', dport: 51820 }).target === 'ACCEPT', 'OpenWrt: our ZeroTier and WireGuard equipment keep their tunnels');
  ok(fw({ ...ap, dst: '1.1.1.1', proto: 'udp', dport: 53 }).target === 'ACCEPT' && fw({ ...sw, dst: '2606:4700::1', proto: 'tcp', dport: 443 }).target === 'ACCEPT', 'OpenWrt: and keep DNS and everything else, IPv4 and IPv6');
  ok(fw({ ...noMac, dst: '203.0.113.10', proto: 'udp', dport: 51820 }).target === 'ACCEPT', 'OpenWrt: the WireGuard hub endpoint stays reachable even without a MAC on file');
  ok(fw({ ...phone, dst: '10.147.21.9', proto: 'tcp', dport: 22 }).target === 'REJECT', 'OpenWrt: a customer gets no new way onto the management network');
  ok(owRedirected(drv.live, { ...phone, dst: '93.184.216.34', proto: 'tcp', dport: 80 }), 'OpenWrt: the customer\'s web browsing goes to the payment page');
  ok(!owRedirected(drv.live, { ...ap, dst: '93.184.216.34', proto: 'tcp', dport: 80 }) && !owRedirected(drv.live, { ...phone, dst: '10.147.21.60', proto: 'tcp', dport: 80 }), 'OpenWrt: our equipment and the management network are not redirected');

  const inLan = fakeOpenWrt({ overlayInLan: true });
  let err = null; try { await enforceOpenWrt(inLan, opts); } catch (e) { err = e.message; }
  ok(/LAN/.test(err || '') && inLan.live === null && inLan.reverted > 0, 'OpenWrt: a router with the management network in its LAN zone is refused, nothing applied');
}

// ---- what a suspension leaves alone, from inventory and settings ----
{
  const router = { id: 1, name: 'Main router', mgmt_address: '10.241.5.7' };
  const dev = (id, name, extra) => ({ id, name, status: 'Deployed', archived_at: null, mac: null, device_type: 'Access point', iface_roles_json: null, mgmt_address: null, ...extra });
  const siteDevices = [
    dev(1, 'Main router', { mac: 'AA:BB:CC:00:00:01', device_type: 'Router' }),
    dev(2, 'Lobby AP', { mac: '4c5e0c112233', mgmt_address: '10.147.20.5', mgmt_overlay: 'WireGuard' }),
    dev(3, 'Core switch', { mac: 'b8-69-f4-aa-bb-cc', device_type: 'Switch', mgmt_address: '10.241.9.9', mgmt_overlay: 'ZeroTier' }),
    dev(4, 'Back AP', { mac: '', mgmt_address: '10.241.9.10', mgmt_overlay: 'ZeroTier' }),
    dev(5, 'Old AP', { mac: '00:11:22:33:44:55', archived_at: '2026-01-01' }),
    dev(6, 'Spare AP', { mac: '00:11:22:33:44:66', status: 'In stock' }),
    dev(7, 'Guest router', { mac: '00:11:22:33:44:77', device_type: 'Router', mgmt_address: '10.147.20.7' }),
    dev(8, 'Roof radio', { mac: '00:11:22:33:44:88', iface_roles_json: '{"ether1":"WAN1"}' })
  ];
  const m = managementExemptions({ router, siteDevices, settings: { wg_supernet: '10.147.0.0/16', wg_subnet: '10.147.20.0/24' }, endpointIps: ['203.0.113.10', 'not-an-ip'] });
  ok(m.equipmentMacs.join() === '4C:5E:0C:11:22:33,B8:69:F4:AA:BB:CC', 'our deployed access points and switches at the site are exempt by MAC, however the MAC was typed');
  ok(!m.equipmentMacs.some(x => /AA:BB:CC:00:00:01|44:55|44:66|44:77|44:88/.test(x)), 'not the router itself, archived or stocked kit, or anything that routes (it would carry the customer\'s traffic)');
  ok(m.warnings.some(w => /Back AP/.test(w) && /MAC/.test(w)), 'managed equipment with no MAC on file is named, not silently cut');
  ok(m.warnings.some(w => /Guest router/.test(w)), 'and so is a managed router behind this one');
  ok(m.networks.join() === '10.147.0.0/16,10.241.0.0/16', 'the management networks: the WireGuard supernet and the router\'s own overlay');
  ok(managementExemptions({ router, siteDevices: [], settings: { wg_subnet: '10.147.20.0/24', mgmt_overlay_cidr: '10.241.0.0/20' } }).networks.join() === '10.147.20.0/24,10.241.0.0/20', 'a configured overlay range is used as given');
  ok(m.endpoints.join() === '203.0.113.10', 'the WireGuard hub endpoint, by address');
  const asked = [];
  const resolve4 = async (h) => { asked.push(h); return ['203.0.113.10']; };
  ok((await hubEndpointIps('hub.example.com:51820', resolve4)).join() === '203.0.113.10' && asked.join() === 'hub.example.com', 'a hub endpoint given by name is looked up in DNS');
  ok((await hubEndpointIps('203.0.113.10:51820', resolve4)).join() === '203.0.113.10' && asked.length === 1, 'one given by address is used as is');
  ok((await hubEndpointIps('hub.example.com:51820', async () => { throw new Error('SERVFAIL'); })).length === 0 && (await hubEndpointIps('', resolve4)).length === 0, 'a lookup that fails, or no endpoint, gives nothing rather than an error');
}

// ---- helpers ----
{
  const ifs = { lo: [{ family: 'IPv4', address: '127.0.0.1', cidr: '127.0.0.1/8', internal: true }],
    wg0: [{ family: 'IPv4', address: '10.147.21.1', cidr: '10.147.21.1/24' }], zt0: [{ family: 'IPv4', address: '10.241.171.36', cidr: '10.241.171.36/16' }] };
  ok(captiveIpFor('10.147.21.40', ifs) === '10.147.21.1' && captiveIpFor('10.241.3.3', ifs) === '10.241.171.36', 'each router is sent to this server\'s address on its own overlay');
  ok(captiveIpFor('172.16.0.5', ifs, '1.2.3.4') === '1.2.3.4', 'with a configured fallback');
  ok(gardenHosts('', 'bad host!, 9.9.9.9\npay.example.com').join() === '9.9.9.9,pay.example.com', 'a custom garden list is cleaned');
  ok(gardenHosts('', '').length === DEFAULT_GARDEN.length, 'blank means the Stripe defaults');
}

// ---- the flow, through the API ----
{
  const B = process.env.BASE ?? 'http://localhost:3000';
  let cookie = '';
  const call = async (p, { method = 'GET', body } = {}) => {
    const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; }
    if (cookie) h.cookie = cookie;
    const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, text: t, headers: r.headers };
  };
  await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });
  await call('/api/settings', { method: 'PUT', body: { public_base_url: 'https://noc.example.com' } });
  ok((await call('/api/suspension/settings')).json.auto === false, 'automatic suspension starts OFF until someone reviews and turns it on');
  await call('/api/suspension/settings', { method: 'PUT', body: { auto: true } });

  const acct = (await call('/api/accounts')).json[0];
  const cust = (await call('/api/customers', { body: { name: 'Late Payer LLC', account_ids: [acct.id], billing_email: '' } })).json;
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const inv = (await call('/api/billing/invoices', { body: { customer_id: cust.id, date: day(-40), due_date: day(-12), items: [{ description: 'Internet', quantity: 1, unit_price: 120, taxable: 0 }] } })).json;
  await call(`/api/billing/invoices/${inv.id}/send`, { body: {} });

  let s = (await call(`/api/customers/${cust.id}/suspension`)).json;
  ok(s.standing.due && s.standing.balance === 120 && s.standing.daysLate === 12, 'a customer 12 days late is due for suspension');
  ok(/\/suspended\/[0-9a-f]{36}$/.test(s.landing_url || ''), 'and has a private payment-page link');
  const rep = (await call('/api/suspension/report')).json;
  ok(rep.due.some(c => c.id === cust.id) && rep.policy.graceDays === 10, 'the report lists them as late');

  ok((await call('/api/suspension/run', { body: {} })).status === 200, 'the pass can be run on demand');
  s = (await call(`/api/customers/${cust.id}/suspension`)).json;
  ok(s.suspended_at && s.suspended_by === 'auto' && s.status === 'Suspended', 'the pass suspended them automatically');
  ok(s.log.some(l => l.action === 'suspend' && /12 days past due/.test(l.reason)), 'with a reason in the history');
  ok((await call('/api/suspension/report')).json.suspended.some(c => c.id === cust.id), 'the report lists them as suspended');

  // The page they land on.
  const token = s.landing_url.split('/').pop();
  const page = await call('/suspended/' + token);
  ok(page.status === 200 && /paused/.test(page.text) && /\$120\.00/.test(page.text) && /href="\/pay\/[0-9a-f]+"/.test(page.text), 'the landing page says paused, shows the balance, and links to pay');
  ok(page.headers.get('cache-control') === 'no-store', 'and is never cached');
  ok((await call('/suspended/' + 'f'.repeat(36))).status === 404, 'a wrong token finds nothing');

  // An arrangement restores them.
  ok((await call(`/api/customers/${cust.id}/arrangements`, { body: { kind: 'installments', count: 3, first_due: day(5) } })).json.action === 'restore', 'a payment plan restores service straight away');
  s = (await call(`/api/customers/${cust.id}/suspension`)).json;
  ok(!s.suspended_at && s.arrangement && s.arrangement.progress.length === 3 && s.standing.protectedBy === 'installments', 'protected by the plan, three payments scheduled');
  ok(/Payment plan: next payment/.test((await call('/suspended/' + token)).text), 'and the landing page shows the next payment');

  // Cancel it → suspended again on the next pass.
  await call(`/api/arrangements/${s.arrangement.id}/cancel`, { body: {} });
  ok((await call(`/api/customers/${cust.id}/suspension`)).json.suspended_at, 'cancelling the plan puts the normal policy back — they are suspended again');

  // Staff override with a hold.
  ok((await call(`/api/customers/${cust.id}/service/restore`, { body: { reason: 'promised Friday', hold_until: day(-1) } })).status === 400, 'a hold in the past is refused');
  ok((await call(`/api/customers/${cust.id}/service/restore`, { body: { reason: 'promised Friday', hold_until: day(3) } })).status === 200, 'staff can restore with a hold');
  await call('/api/suspension/run', { body: {} });
  s = (await call(`/api/customers/${cust.id}/suspension`)).json;
  ok(!s.suspended_at && s.standing.held, 'and the next pass leaves them on while the hold lasts');
  ok((await call('/api/suspension/report')).json.overrides.some(c => c.id === cust.id), 'the report shows the override');

  // Payment ends it.
  await call(`/api/customers/${cust.id}/suspension`, { method: 'PUT', body: { hold_until: '' } });
  await call('/api/suspension/run', { body: {} });
  ok((await call(`/api/customers/${cust.id}/suspension`)).json.suspended_at, 'hold cleared → suspended again');
  await call(`/api/billing/invoices/${inv.id}/pay`, { body: { amount: 120, method: 'card' } });
  await new Promise(r => setTimeout(r, 400));
  s = (await call(`/api/customers/${cust.id}/suspension`)).json;
  ok(!s.suspended_at && s.standing.balance === 0 && s.log.some(l => l.action === 'restore' && /paid in full/.test(l.reason)), 'paying restores them within moments, no waiting for the hourly pass');

  // A manual suspension is not lifted by the policy.
  await call(`/api/customers/${cust.id}/service/suspend`, { body: { reason: 'abuse complaint' } });
  await call('/api/suspension/run', { body: {} });
  ok((await call(`/api/customers/${cust.id}/suspension`)).json.suspended_at, 'a suspension a person made stays until a person lifts it');
  await call(`/api/customers/${cust.id}/service/restore`, { body: { reason: 'resolved' } });

  // Exempt.
  const inv2 = (await call('/api/billing/invoices', { body: { customer_id: cust.id, date: day(-40), due_date: day(-20), items: [{ description: 'Internet', quantity: 1, unit_price: 50, taxable: 0 }] } })).json;
  await call(`/api/billing/invoices/${inv2.id}/send`, { body: {} });
  await call(`/api/customers/${cust.id}/suspension`, { method: 'PUT', body: { exempt: true, exempt_reason: 'hospital' } });
  await call('/api/suspension/run', { body: {} });
  ok(!(await call(`/api/customers/${cust.id}/suspension`)).json.suspended_at, 'an exempt customer is not suspended however late');

  // Settings.
  ok((await call('/api/suspension/settings', { method: 'PUT', body: { graceDays: -1 } })).status === 400, 'bad policy numbers are refused');
  ok((await call('/api/suspension/settings', { method: 'PUT', body: { graceDays: 15, garden: 'pay.example.com' } })).status === 200
    && (await call('/api/suspension/settings')).json.garden.includes('pay.example.com'), 'the policy and walled garden can be changed');

  // The captive redirect: a request FROM a router's management address lands on that customer's page.
  const dbp = process.env.TEST_DB_PATH;
  if (dbp) {
    const db = new DatabaseSync(dbp);
    const site = Number(db.prepare("INSERT INTO sites (account_id, customer_id, name) VALUES (?,?, 'Late Payer HQ')").run(acct.id, cust.id).lastInsertRowid);
    db.prepare("INSERT INTO devices (name, status, management_mode, platform, mgmt_address, admin_password, assigned_type, assigned_site_id) VALUES ('Late router','Deployed','platform','routeros','127.0.0.1','x','site',?)").run(site);
    db.close();
    let cap = null; try { cap = await fetch('http://127.0.0.1:3080/hotspot-detect.html', { redirect: 'manual' }); } catch {}
    if (cap) ok(cap.status === 302 && cap.headers.get('location') === `https://noc.example.com/suspended/${token}`, 'the captive port sends the router\'s customers to their own payment page');
    else ok(true, 'skipped: captive port in use by another test server');
  } else ok(true, 'skipped: no database path');

  const sup = async () => { let c2 = ''; const r1 = await fetch(B + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'support@geekitek.test', password: 'support123' }) });
    c2 = r1.headers.get('set-cookie').split(';')[0]; return (await fetch(B + `/api/customers/${cust.id}/service/suspend`, { method: 'POST', headers: { cookie: c2, 'content-type': 'application/json' }, body: '{}' })).status; };
  ok(await sup() === 403, 'support staff cannot suspend customers');
}

// ---- an archived router is never contacted; its rules come off when it is reactivated ----
if (process.env.TEST_DB_PATH) {
  const B = process.env.BASE ?? 'http://localhost:3000';
  let cookie = '';
  const call = async (p, { method = 'GET', body } = {}) => {
    const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; }
    if (cookie) h.cookie = cookie;
    const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j };
  };
  const hits = [];
  const fake = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.setHeader('content-type', 'application/json'); res.end(req.method === 'GET' ? '[]' : '{}'); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });
  await call('/api/suspension/settings', { method: 'PUT', body: { auto: true } });
  const acct = (await call('/api/accounts')).json[0];
  const cust = (await call('/api/customers', { body: { name: 'Pulled Router LLC', account_ids: [acct.id], billing_email: '' } })).json;
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const inv = (await call('/api/billing/invoices', { body: { customer_id: cust.id, date: day(-60), due_date: day(-30), items: [{ description: 'Internet', quantity: 1, unit_price: 80, taxable: 0 }] } })).json;
  await call(`/api/billing/invoices/${inv.id}/send`, { body: {} });
  const db = new DatabaseSync(process.env.TEST_DB_PATH);
  // This machine has no address on a management overlay, so give the payment-page redirect a fallback.
  db.prepare("INSERT INTO settings (key, value) VALUES ('captive_redirect_ip', '127.0.0.1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  const site = Number(db.prepare("INSERT INTO sites (account_id, customer_id, name) VALUES (?,?, 'Pulled Router site')").run(acct.id, cust.id).lastInsertRowid);
  const devId = Number(db.prepare(`INSERT INTO devices (name, status, management_mode, platform, mgmt_address, admin_password, assigned_type, assigned_site_id, iface_roles_json)
    VALUES ('Pulled router','Deployed','platform','routeros',?,'x','site',?,'{"ether1":"WAN1"}')`).run('127.0.0.1:' + fake.address().port, site).lastInsertRowid);

  const row = () => db.prepare('SELECT state, detail, attempts FROM suspension_devices WHERE device_id=?').get(devId) || {};
  await call('/api/suspension/run', { body: {} });
  ok((await call(`/api/customers/${cust.id}/suspension`)).json.suspended_at && hits.length > 0, 'control: suspending the customer reaches their router');
  // That router has no LAN list, so the change fails.
  ok(row().state === 'pending' && /LAN/.test(row().detail || '') && row().attempts >= 1, 'a router change that fails is recorded as pending, with why, to be retried');
  // Then it is pulled from the field.
  await call('/api/devices/' + devId, { method: 'DELETE', body: { reason: 'pulled' } });
  hits.length = 0;
  await call('/api/suspension/run', { body: {} });
  ok(hits.length === 0, 'the hourly retry does not contact a router that has been archived');
  ok(row().state === 'deactivated' && /reactivated/i.test(row().detail || ''), 'it is recorded as deactivated, not left retrying, and says what happens next');

  await call(`/api/devices/${devId}/restore`, { body: {} });
  for (let i = 0; i < 20 && !hits.length; i++) await new Promise(r => setTimeout(r, 100));
  ok(hits.some(h => /firewall/.test(h)), 'reactivating it takes the suspension rules off straight away, so it cannot go back out still blocking');
  db.close(); fake.close();
}

// ---- a router that will not answer: retried on schedule, staff told, a paid customer never left blocked ----
if (process.env.TEST_DB_PATH) {
  const B = process.env.BASE ?? 'http://localhost:3000';
  let cookie = '';
  const call = async (p, { method = 'GET', body } = {}) => {
    const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; }
    if (cookie) h.cookie = cookie;
    const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j };
  };
  const hits = [];
  const fake = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.statusCode = 503; res.end(''); });   // up, but failing
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });
  await call('/api/suspension/settings', { method: 'PUT', body: { auto: true } });
  const acct = (await call('/api/accounts')).json[0];
  const cust = (await call('/api/customers', { body: { name: 'Unreachable Router LLC', account_ids: [acct.id], billing_email: '' } })).json;
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const inv = (await call('/api/billing/invoices', { body: { customer_id: cust.id, date: day(-60), due_date: day(-30), items: [{ description: 'Internet', quantity: 1, unit_price: 90, taxable: 0 }] } })).json;
  await call(`/api/billing/invoices/${inv.id}/send`, { body: {} });
  const db = new DatabaseSync(process.env.TEST_DB_PATH);
  db.prepare("INSERT INTO settings (key, value) VALUES ('captive_redirect_ip', '127.0.0.1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  const site = Number(db.prepare("INSERT INTO sites (account_id, customer_id, name) VALUES (?,?, 'Unreachable site')").run(acct.id, cust.id).lastInsertRowid);
  const devId = Number(db.prepare(`INSERT INTO devices (name, status, management_mode, platform, mgmt_address, admin_password, assigned_type, assigned_site_id, iface_roles_json)
    VALUES ('Flaky router','Deployed','platform','routeros',?,'x','site',?,'{"ether1":"WAN1"}')`).run('127.0.0.1:' + fake.address().port, site).lastInsertRowid);
  const row = () => db.prepare('SELECT want, state, attempts FROM suspension_devices WHERE device_id=?').get(devId) || {};
  const age = (min, extra = '') => db.prepare(`UPDATE suspension_devices SET updated_at=datetime('now', ?)${extra} WHERE device_id=?`).run(`-${min} minutes`, devId);
  const notes = async (re) => ((await call('/api/notifications')).json.items || []).filter(n => re.test(n.title) && n.title.includes('Unreachable Router LLC'));

  await call('/api/suspension/run', { body: {} });
  ok(row().want === 'suspended' && row().state === 'pending', 'the suspension could not be applied: pending');
  await call(`/api/billing/invoices/${inv.id}/pay`, { body: { amount: 90, method: 'card' } });
  await new Promise(r => setTimeout(r, 400));
  ok(row().want === 'normal' && row().state === 'pending' && row().attempts === 1, 'they paid; lifting it fails too — counted from one again, because it is a different change');

  await call('/api/suspension/run', { body: {} });
  ok(row().attempts === 1, 'not retried straight away');
  age(11); hits.length = 0;
  await call('/api/suspension/run', { body: {} });
  ok(hits.length > 0 && row().attempts === 2, 'ten minutes later it is tried again');
  age(11);
  await call('/api/suspension/run', { body: {} });
  ok(row().attempts === 3 && (await notes(/still blocked/i)).length === 1, 'on the third failure staff are told: paid, still blocked');
  age(11);
  await call('/api/suspension/run', { body: {} });
  ok(row().attempts === 4 && (await notes(/still blocked/i)).length === 1, 'told once, not every hour');
  age(61, ', attempts=500'); hits.length = 0;
  await call('/api/suspension/run', { body: {} });
  ok(hits.length > 0, 'it never stops trying to lift it');
  const rep = (await call('/api/suspension/report')).json;
  ok((rep.stuck || []).some(s => s.customer_id === cust.id && s.kind === 'restore'), 'the Suspensions page lists them as needing attention');

  // Applying a suspension that will not go on: given up after three days, staff told.
  await call(`/api/customers/${cust.id}/service/suspend`, { body: { reason: 'abuse complaint' } });
  ok(row().want === 'suspended' && row().attempts === 1, 'a new suspension starts its own count');
  age(61, ', attempts=71');
  await call('/api/suspension/run', { body: {} });
  ok(row().attempts === 72 && (await notes(/not applied/i)).length === 1, 'after three days of failures it is given up, and staff are told');
  age(120); hits.length = 0;
  await call('/api/suspension/run', { body: {} });
  ok(hits.length === 0, 'and then it stops trying');
  ok(((await call('/api/suspension/report')).json.stuck || []).some(s => s.customer_id === cust.id && s.kind === 'suspend'), 'listed as needing attention too');
  db.close(); fake.close();
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
