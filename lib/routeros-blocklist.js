// RouterOS threat blocklist: make the netinv-blocklist address-list equal the wanted set, in bounded
// batches, and keep one enabled input DROP for it as the first input rule. Success means the router
// was re-read afterwards and shows exactly that; a half-applied list is reported as pending.
import { randomUUID } from 'node:crypto';

export const LIST = 'netinv-blocklist';
export const COMMENT = 'netinv auto-block';
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const off = (x) => x.disabled === 'true' || x.disabled === true;
const dyn = (x) => x.dynamic === 'true' || x.dynamic === true;

/** api(path, method='GET', body) → { status, body } (RouterOS REST). */
export async function reconcileRouterOSBlocklist(api, ips, { limit = Infinity, batch = 128 } = {}) {
  const read = async (path) => {
    const r = await api(path);
    if (!r || r.status >= 400) throw new Error('Cannot read ' + path);
    const a = JSON.parse(r.body);
    if (!Array.isArray(a)) throw new Error('Invalid response from ' + path);
    return a;
  };
  const write = async (path, method, body) => {
    const r = await api(path, method, body);
    if (!r || r.status >= 400) throw new Error(`${method} ${path} failed (${r ? r.status : 'no response'})`);
    return r.body ? JSON.parse(r.body) : null;
  };
  // Addresses are written into a RouterOS script, so only strict IPv4 literals may pass.
  if (!Array.isArray(ips) || ips.some(ip => typeof ip !== 'string' || !IPV4.test(ip))) throw new Error('Invalid IPv4 blocklist');
  const want = new Set(ips);

  // Never block the router's own addresses or anyone logged in to it right now (that includes us).
  const protectedIps = new Set([
    ...(await read('/rest/user/active')).map(x => String(x.address || '')),
    ...(await read('/rest/ip/address')).map(x => String(x.address || '').split('/')[0]),
  ]);
  if (ips.some(ip => protectedIps.has(ip.replace(/\/32$/, '')))) throw new Error('Blocklist contains an address used by this router or its current management session');

  const entries = (await read('/rest/ip/firewall/address-list')).filter(e => e.list === LIST);
  const have = new Set(entries.filter(e => !off(e)).map(e => e.address));
  let budget = limit, added = 0, removed = 0, pending = false;

  const missing = ips.filter(ip => !have.has(ip));
  for (let i = 0; i < missing.length;) {
    if (budget <= 0) { pending = true; break; }
    const chunk = missing.slice(i, i + Math.min(batch, budget));
    i += chunk.length; budget -= chunk.length;
    const name = 'netinv-sync-' + randomUUID().slice(0, 10);
    const source = chunk.map(ip => `/ip firewall address-list add list=${LIST} address=${ip}`).join('\n');
    const created = await write('/rest/system/script', 'PUT', { name, source, policy: 'read,write' });
    try { await write('/rest/system/script/run', 'POST', { number: name }); }
    finally { if (created && created['.id']) await api('/rest/system/script/' + encodeURIComponent(created['.id']), 'DELETE'); }
    added += chunk.length;
  }
  for (const e of entries) {
    if (want.has(e.address) && !off(e)) continue;
    if (budget-- <= 0) { pending = true; break; }
    await write('/rest/ip/firewall/address-list/' + encodeURIComponent(e['.id']), 'DELETE');
    removed++;
  }

  // One enabled input DROP for the list, first among the input rules.
  let rules = await read('/rest/ip/firewall/filter');
  const managed = rules.filter(x => x.chain === 'input' && x['src-address-list'] === LIST && x.action === 'drop');
  if (managed.length > 1) throw new Error('More than one input drop rule uses ' + LIST + '; resolve by hand');
  let ruleAdded = false, ruleMoved = false, rid;
  if (managed.length) {
    rid = managed[0]['.id'];
    if (off(managed[0])) await write('/rest/ip/firewall/filter/' + encodeURIComponent(rid), 'PATCH', { disabled: 'false' });
  } else {
    rid = (await write('/rest/ip/firewall/filter', 'PUT', { chain: 'input', 'src-address-list': LIST, action: 'drop', comment: COMMENT }))['.id'];
    ruleAdded = true;
    rules = await read('/rest/ip/firewall/filter');
  }
  const first = rules.find(x => x.chain === 'input' && !dyn(x));
  if (first && first['.id'] !== rid) {
    await write('/rest/ip/firewall/filter/move', 'POST', { numbers: rid, destination: first['.id'] });
    ruleMoved = true;
  }

  // Re-read and prove it.
  const after = await read('/rest/ip/firewall/filter');
  const inputs = after.filter(x => x.chain === 'input' && !off(x));
  const lead = inputs.find(x => !dyn(x));
  if (!lead || lead['.id'] !== rid || lead.action !== 'drop' || lead['src-address-list'] !== LIST)
    throw new Error('The blocklist drop is not the first enabled input rule');
  if (inputs.some(x => dyn(x) && x.action !== 'drop' && inputs.indexOf(x) < inputs.indexOf(lead)))
    throw new Error('A dynamic input rule ahead of the blocklist drop could accept blocked traffic');
  if (!pending) {
    const now = new Set((await read('/rest/ip/firewall/address-list')).filter(e => e.list === LIST && !off(e)).map(e => e.address));
    if (now.size !== want.size || ips.some(ip => !now.has(ip))) throw new Error(`Address list holds ${now.size} of ${want.size} wanted addresses after sync`);
  }
  return { added, removed, pending, total: ips.length, ruleAdded, ruleMoved };
}
