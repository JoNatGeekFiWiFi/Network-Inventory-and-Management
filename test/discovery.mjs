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
import { inventoryReview } from '../lib/overlay-review.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
for (const key of ['wg_public_key','zt_node_id','archived_at','prev_mgmt_address','discovery_ref','discovery_address'])
  if (!db.prepare('PRAGMA table_info(devices)').all().some(c => c.name === key)) db.exec('ALTER TABLE devices ADD COLUMN '+key+' TEXT');
db.exec("CREATE TABLE wg_peers(public_key TEXT,address TEXT); INSERT INTO devices(name,zt_node_id,archived_at) VALUES ('old','0123456789','yesterday')");
const peer = { public_key:'A'.repeat(43)+'=',allowed_ips:['192.0.2.1/32'] };
const staff = { public_key:'B'.repeat(43)+'=',allowed_ips:['192.0.2.2/32'] };
db.prepare('INSERT INTO wg_peers VALUES (?,?)').run(staff.public_key,'192.0.2.2');
const member = (id,ip,authorized=true) => ({nodeId:id,config:{authorized,ipAssignments:[ip]}});
const review = cb => inventoryReview(db,[peer,staff],[member('0123456789','192.0.2.3'),member('aaaaaaaabb','192.0.2.4',false),member('ccccccccdd','192.0.2.5')],cb);
ok(review().rows.length===2 && !review().pending.length,'preview excludes archived, staff and unauthorized without writing');
const ids=[];
ok(review(id=>ids.push(id)).added===2 && ids.length===2,'imports both sources with audit callbacks');
ok(review(()=>{}).added===0 && review().pending.length===2,'repeat is idempotent');
ok(db.prepare("SELECT count(*) n FROM devices WHERE online=0 AND mgmt_address IS NULL AND status='In stock' AND platform='unknown'").get().n===2,'no active management targets');
ok((await call('/api/discovery/import',{body:{enabled:'yes'}})).status===400,'strict toggle');
for (const enabled of [true,false]) {
  const response=await call('/api/discovery/import',{body:{enabled}});
  ok(response.json?.enabled===enabled,'save auto-import '+enabled);
}
// ---- credential list API: passwords go in and never come back --------------------------------
{
  const empty = await call('/api/discovery/creds');
  ok(empty.status === 200 && Array.isArray(empty.json.creds), 'operator can list credentials');
  ok(!JSON.stringify(empty.json).includes('password'), 'the list response has no password field');
  const noPw = await call('/api/discovery/creds', { body: { label: 'x' } });
  ok(noPw.status === 400, 'a credential with no password is refused');
  const added = await call('/api/discovery/creds', { body: { label: 'fleet-A', username: 'admin', password: 'secret-one', platform: 'routeros' } });
  ok(added.status === 200 && added.json.id > 0, 'a credential is stored');
  const list = await call('/api/discovery/creds');
  ok(list.json.creds.some(c => c.label === 'fleet-A' && c.username === 'admin' && c.platform === 'routeros'), 'label, user and platform are readable');
  ok(!JSON.stringify(list.json).includes('secret-one'), 'THE PASSWORD IS NEVER RETURNED');
  const bad = await call('/api/discovery/creds', { body: { password: 'p', platform: 'not-a-platform' } });
  ok(bad.status === 200 && (await call('/api/discovery/creds')).json.creds.every(c => c.platform === null || ['routeros','openwrt'].includes(c.platform)),
     'an unknown platform is stored as "either" rather than silently accepted');
  const del = await call('/api/discovery/creds/' + added.json.id, { method: 'DELETE' });
  ok(del.status === 200, 'a credential can be deleted');
  ok(!(await call('/api/discovery/creds')).json.creds.some(c => c.id === added.json.id), 'and is gone from the list');
  ok((await call('/api/discovery/creds/999999', { method: 'DELETE' })).status === 404, 'deleting an unknown credential is a 404');
}

// ---- enroll guards ---------------------------------------------------------------------------
{
  const r1 = await call('/api/discovery/enroll', { body: { overlay: 'ZeroTier' } });
  ok(r1.status === 400, 'enroll requires overlay, identity and address');
  const r2 = await call('/api/discovery/enroll', { body: { overlay: 'ZeroTier', identity: 'abc', address: 'not-an-ip' } });
  ok(r2.status === 400, 'enroll refuses a non-IPv4 address');
}


// ---- updating a credential in place ----------------------------------------------------------
// New routers arrive with random passwords, so the same entry has to be editable without losing its
// place in the try-order or its history.
{
  const made = await call('/api/discovery/creds', { body: { label: 'bench', username: 'admin', password: 'first-pw', platform: 'routeros', sort_order: 5 } });
  const id = made.json.id;
  const upd = await call('/api/discovery/creds/' + id, { method: 'PUT', body: { password: 'second-pw' } });
  ok(upd.status === 200 && upd.json.password_changed === true, 'a password can be replaced');
  const after = (await call('/api/discovery/creds')).json.creds.find(c => c.id === id);
  ok(after && after.label === 'bench' && after.sort_order === 5 && after.platform === 'routeros',
     'replacing the password keeps the label, order and platform');
  ok(!JSON.stringify((await call('/api/discovery/creds')).json).includes('second-pw'), 'the new password is not returned either');
  const blank = await call('/api/discovery/creds/' + id, { method: 'PUT', body: { label: 'renamed', password: '' } });
  ok(blank.status === 200 && blank.json.password_changed === false, 'a blank password means "leave it alone"');
  ok((await call('/api/discovery/creds')).json.creds.find(c => c.id === id).label === 'renamed', 'and other fields still update');
  const disabled = await call('/api/discovery/creds/' + id, { method: 'PUT', body: { enabled: false } });
  ok(disabled.status === 200, 'an entry can be disabled without deleting it');
  ok((await call('/api/discovery/creds/' + id, { method: 'PUT', body: {} })).status === 200, 'an empty update is harmless');
  ok((await call('/api/discovery/creds/999999', { method: 'PUT', body: { label: 'x' } })).status === 404, 'updating an unknown credential is a 404');
  await call('/api/discovery/creds/' + id, { method: 'DELETE' });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
