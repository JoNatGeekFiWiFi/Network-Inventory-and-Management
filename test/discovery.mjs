const B = process.env.BASE ?? 'http://localhost:3000'; let cookie = '';
async function call(p, { method = 'GET', body } = {}) { const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; } if (cookie) h.cookie = cookie; const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, t }; }
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };
{ const r = await call('/api/discovery'); ok(r.status === 401 || r.status === 403, 'discovery requires a login'); }
await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });
import { unmatched } from '../lib/overlay-review.js';
const r = await call('/api/discovery');
ok(r.status === 200 && Array.isArray(r.json.rows), 'operator can review members');
ok(r.json.unavailable.includes('ZeroTier'), 'missing source marked unavailable');
const rows = unmatched([{wg_public_key:'old',zt_node_id:'ABC'}],
  [{public_key:'old'}, {public_key:'new',allowed_ips:['10.0.0.0/24','10.0.0.2/32'],secret:'hidden'}],
  [{config:{nodeId:'abc'}},{id:'def'}]);
ok(rows.length === 2 && rows[1].identity === 'def', 'matches stable identifiers');
ok(rows[0].address === '10.0.0.2/32' && !JSON.stringify(rows).includes('hidden'), 'only selected fields and host route');
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
