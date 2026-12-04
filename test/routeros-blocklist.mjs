// RouterOS blocklist reconcile against a fake REST router.
import { reconcileRouterOSBlocklist, LIST } from '../lib/routeros-blocklist.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
const throws = async (f, re, m) => { try { await f(); ok(false, m); } catch (e) { ok(re.test(e.message), m + ' (' + e.message + ')'); } };

function router({ rules = null, list = [], active = [{ address: '10.241.0.1' }], own = [{ address: '192.168.88.1/24' }], scriptFail = false } = {}) {
  let n = 100;
  const st = {
    rules: rules || [
      { '.id': '*D', chain: 'input', action: 'accept', dynamic: 'true', disabled: 'false', 'connection-state': 'established' },
      { '.id': '*1', chain: 'input', action: 'accept', 'connection-state': 'established,related', disabled: 'false' },
      { '.id': '*2', chain: 'input', action: 'accept', protocol: 'icmp', disabled: 'false' },
      { '.id': '*3', chain: 'forward', action: 'fasttrack-connection', disabled: 'false' },
    ].filter(r => r['.id'] !== '*D'),
    list: list.map(a => ({ '.id': '*L' + n++, list: LIST, address: a, disabled: 'false' })),
    scripts: {}, calls: [],
  };
  const api = async (path, method = 'GET', body) => {
    st.calls.push(method + ' ' + path);
    const J = (x) => ({ status: 200, body: JSON.stringify(x) });
    if (path === '/rest/user/active') return J(active);
    if (path === '/rest/ip/address') return J(own);
    if (path === '/rest/ip/firewall/address-list' && method === 'GET') return J(st.list);
    if (path.startsWith('/rest/ip/firewall/address-list/') && method === 'DELETE') { const id = decodeURIComponent(path.split('/').pop()); st.list = st.list.filter(e => e['.id'] !== id); return { status: 204, body: '' }; }
    if (path === '/rest/system/script' && method === 'PUT') { const id = '*S' + n++; st.scripts[body.name] = { id, source: body.source }; return J({ '.id': id }); }
    if (path === '/rest/system/script/run') {
      if (scriptFail) return { status: 400, body: '{}' };
      for (const line of st.scripts[body.number].source.split('\n')) { const a = /address=(\S+)$/.exec(line)[1]; st.list.push({ '.id': '*L' + n++, list: LIST, address: a, disabled: 'false' }); }
      return J([]);
    }
    if (path.startsWith('/rest/system/script/') && method === 'DELETE') { const id = decodeURIComponent(path.split('/').pop()); for (const k of Object.keys(st.scripts)) if (st.scripts[k].id === id) delete st.scripts[k]; return { status: 204, body: '' }; }
    if (path === '/rest/ip/firewall/filter' && method === 'GET') return J(st.rules);
    if (path === '/rest/ip/firewall/filter' && method === 'PUT') { const r = { '.id': '*R' + n++, disabled: 'false', ...body }; st.rules.push(r); return J(r); }
    if (path === '/rest/ip/firewall/filter/move') { const i = st.rules.findIndex(r => r['.id'] === body.numbers); const [r] = st.rules.splice(i, 1); st.rules.splice(st.rules.findIndex(x => x['.id'] === body.destination), 0, r); return J([]); }
    if (path.startsWith('/rest/ip/firewall/filter/') && method === 'PATCH') { const id = decodeURIComponent(path.split('/').pop()); Object.assign(st.rules.find(r => r['.id'] === id), body); return J({}); }
    return { status: 404, body: '{}' };
  };
  return { api, st };
}
const ips = Array.from({ length: 300 }, (_, i) => `198.51.${Math.floor(i / 250)}.${(i % 250) + 1}`);
const firstInput = (st) => st.rules.find(r => r.chain === 'input' && r.dynamic !== 'true');

{ const { api, st } = router();
  const r = await reconcileRouterOSBlocklist(api, ips);
  ok(r.added === 300 && !r.pending && st.list.length === 300, 'fresh router: all 300 addresses added');
  ok(st.calls.filter(c => c === 'POST /rest/system/script/run').length === 3, 'in 128-address script batches (3 runs)');
  ok(Object.keys(st.scripts).length === 0, 'temporary scripts are deleted');
  ok(r.ruleAdded && r.ruleMoved && firstInput(st).action === 'drop' && firstInput(st)['src-address-list'] === LIST, 'drop rule added AND moved ahead of the existing accepts');
  const again = await reconcileRouterOSBlocklist(api, ips);
  ok(again.added === 0 && again.removed === 0 && !again.ruleAdded && !again.ruleMoved, 'second run changes nothing');
}
{ const { api, st } = router();
  const r = await reconcileRouterOSBlocklist(api, ips, { limit: 200 });
  ok(r.pending && st.list.length === 200 && firstInput(st)['src-address-list'] === LIST, 'limited pass: partial list reported pending, rule already first');
  const r2 = await reconcileRouterOSBlocklist(api, ips, { limit: 200 });
  ok(!r2.pending && st.list.length === 300, 'next pass completes and verifies');
}
{ const rules = [{ '.id': '*1', chain: 'input', action: 'accept', disabled: 'false' }, { '.id': '*9', chain: 'input', action: 'drop', 'src-address-list': LIST, disabled: 'true', comment: 'netinv auto-block' }];
  const { api, st } = router({ rules, list: ['203.0.113.7', ...ips] });
  const r = await reconcileRouterOSBlocklist(api, ips);
  ok(r.removed === 1 && !st.list.some(e => e.address === '203.0.113.7'), 'stale address removed');
  ok(firstInput(st)['.id'] === '*9' && firstInput(st).disabled === 'false', 'an existing disabled rule is re-enabled and moved first');
}
{ const rules = [{ '.id': '*a', chain: 'input', action: 'drop', 'src-address-list': LIST, disabled: 'false' }, { '.id': '*b', chain: 'input', action: 'drop', 'src-address-list': LIST, disabled: 'false' }];
  const { api } = router({ rules });
  await throws(() => reconcileRouterOSBlocklist(api, ips), /More than one/, 'duplicate managed rules are refused');
}
{ const { api, st } = router({ active: [{ address: '198.51.0.5' }] });
  await throws(() => reconcileRouterOSBlocklist(api, ips), /management session/, 'list containing a logged-in address is refused');
  ok(st.calls.every(c => c.startsWith('GET')), 'and nothing was written');
}
{ const { api } = router({ own: [{ address: '198.51.0.9/24' }] });
  await throws(() => reconcileRouterOSBlocklist(api, ips), /used by this router/, "list containing the router's own address is refused");
}
{ const { api } = router();
  await throws(() => reconcileRouterOSBlocklist(api, ['1.2.3.4 ; /system reset-configuration']), /Invalid IPv4/, 'script injection via an address is refused');
}
{ const { api, st } = router({ scriptFail: true });
  await throws(() => reconcileRouterOSBlocklist(api, ips), /failed/, 'a failing batch is an error, not success');
  ok(Object.keys(st.scripts).length === 0, 'and its script is still deleted');
}
{ const rules = [{ '.id': '*D', chain: 'input', action: 'accept', dynamic: 'true', disabled: 'false' }, { '.id': '*1', chain: 'input', action: 'accept', disabled: 'false' }];
  const { api } = router({ rules });
  await throws(() => reconcileRouterOSBlocklist(api, ips), /dynamic input rule/, 'a dynamic accept ahead of the drop fails verification');
}
console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
