// Overlay-discovery HTTP surface: credential list CRUD, a sweep with no overlay configured, and
// single-device re-login routing. The live logging-in is exercised in device-discovery.mjs; here we
// prove the API wiring, auth, and that a sweep with nothing to reach fails safe rather than throwing.
const B = process.env.BASE ?? 'http://localhost:3000'; let cookie = '';
async function call(p, { method = 'GET', body } = {}) { const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; } if (cookie) h.cookie = cookie; const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, t }; }
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// Auth required.
{ const r = await call('/api/discovery/credentials'); ok(r.status === 401 || r.status === 403, 'credentials list requires a login'); }
await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });

// Credentials CRUD. The password goes in but never comes back.
{ const r = await call('/api/discovery/credentials', { body: { password: '' } }); ok(r.status === 400, 'a credential with no password is refused'); }
await call('/api/discovery/credentials', { body: { username: 'root', password: 'onsite-2026', note: 'standard field login' } });
await call('/api/discovery/credentials', { body: { password: 'factory-default' } }); // username defaults to root
let list = (await call('/api/discovery/credentials')).json.list;
ok(list.length === 2, 'two credentials stored');
ok(list.every(c => !('password' in c)), 'the stored password is never returned by the API');
ok(list[0].username === 'root', 'blank username was stored as root');
{ const r = await call('/api/discovery/credentials/' + list[1].id, { method: 'DELETE' }); ok(r.status === 200, 'a credential can be deleted'); }
ok((await call('/api/discovery/credentials')).json.list.length === 1, 'one credential remains after delete');

// A sweep with neither overlay configured must return cleanly: nothing known, nothing unknown.
{ const r = await call('/api/discovery/scan', { body: { enroll: false } });
  ok(r.status === 200, 'a sweep with no overlay configured still returns 200');
  ok(r.json && r.json.unknown === 0 && r.json.known === 0, 'no members seen when neither overlay is set up'); }

// Page summary + sweep switch.
{ const r = await call('/api/discovery'); ok(r.status === 200 && r.json.sweep === 'off', 'the automatic sweep starts off');
  ok(Array.isArray(r.json.devices) && r.json.devices.length === 0, 'nothing waiting for assignment on a fresh install');
  ok(r.json.credentials === 1, 'page reports how many logins are saved'); }
{ await call('/api/discovery/sweep', { method: 'PUT', body: { on: true } });
  ok((await call('/api/discovery')).json.sweep === 'on', 'the sweep can be turned on');
  await call('/api/discovery/sweep', { method: 'PUT', body: { on: false } });
  ok((await call('/api/discovery')).json.sweep === 'off', 'and off again'); }

// Re-login routes by device id.
{ const r = await call('/api/devices/999999/relogin'); ok(r.status === 404, 're-login on a missing device is a 404'); }

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
