// The business's time zone: what "today" means for invoice dates and the suspension clock.
//
// Every date the app stamps or counts from ("due 10 days ago", "invoice dated today") used to be the
// UTC date. In Phoenix that rolls over at 5 pm, so after 5 pm the app lived in tomorrow: invoices
// were dated a day ahead and suspensions could land seven hours early. Now it is a setting.
import { dayIn, isTimeZone } from '../lib/core.js';

let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- the date in a zone, at fixed moments (Phoenix is UTC-7 all year: no daylight saving) ----
{
  const evening = Date.parse('2026-12-02T01:30:00Z');        // 6:30 pm on 1 December in Phoenix
  ok(dayIn('America/Phoenix', evening) === '2026-12-01', 'after 5 pm in Phoenix it is still the 1st there');
  ok(dayIn('UTC', evening) === '2026-12-02', 'while the UTC date has already moved on');
  ok(dayIn('America/Phoenix', Date.parse('2026-07-01T06:59:00Z')) === '2026-06-30' && dayIn('America/Phoenix', Date.parse('2026-07-01T07:00:00Z')) === '2026-07-01', 'Phoenix midnight is 07:00 UTC, summer too');
  ok(dayIn('America/Denver', Date.parse('2026-07-01T06:30:00Z')) === '2026-07-01', 'Denver keeps daylight saving, so in July its midnight is 06:00 UTC');
  ok(isTimeZone('America/Phoenix') && isTimeZone('UTC') && !isTimeZone('Mars/Olympus') && !isTimeZone(''), 'real zone names are recognised; made-up ones and blanks are not');
}

// ---- the setting, through the API ----
{
  const B = process.env.BASE ?? 'http://localhost:3000';
  let cookie = '';
  const call = async (p, { method = 'GET', body } = {}) => {
    const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; }
    if (cookie) h.cookie = cookie;
    const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j };
  };
  await call('/api/login', { body: { email: 'admin@geekitek.test', password: 'admin123' } });

  ok((await call('/api/settings')).json.time_zone === '', 'blank until someone sets it (the app keeps using UTC)');
  ok((await call('/api/settings', { method: 'PUT', body: { time_zone: 'Mars/Olympus' } })).status === 400, 'a zone that does not exist is refused');
  ok((await call('/api/settings', { method: 'PUT', body: { time_zone: 'America/Phoenix' } })).status === 200
    && (await call('/api/settings')).json.time_zone === 'America/Phoenix', 'a real zone is saved');

  // Kiritimati (UTC+14) and Pago Pago (UTC-11) are 25 hours apart, so their dates always differ:
  // if the app's "today" follows the setting, the two readings cannot match.
  await call('/api/settings', { method: 'PUT', body: { time_zone: 'Pacific/Kiritimati' } });
  const ahead = (await call('/api/suspension/settings')).json;
  await call('/api/settings', { method: 'PUT', body: { time_zone: 'Pacific/Pago_Pago' } });
  const behind = (await call('/api/suspension/settings')).json;
  ok(ahead.time_zone === 'Pacific/Kiritimati' && /^\d{4}-\d{2}-\d{2}$/.test(ahead.today || '') && ahead.today > behind.today, 'the suspension clock follows the setting: its "today" is the date in that zone');

  // An invoice created without a date is dated today — in the business's zone.
  const acct = (await call('/api/accounts')).json[0];
  const cust = (await call('/api/customers', { body: { name: 'TZ-TEST ' + Date.now(), account_ids: [acct.id] } })).json;
  const inv = (await call('/api/billing/invoices', { body: { customer_id: cust.id, items: [{ description: 'x', quantity: 1, unit_price: 1, taxable: 0 }] } })).json;
  const got = (await call('/api/billing/invoices/' + inv.id)).json;
  ok(got && got.date === behind.today, 'an invoice dated "today" uses the same date');

  await call('/api/settings', { method: 'PUT', body: { time_zone: '' } });
  ok((await call('/api/settings')).json.time_zone === '', 'and it can be cleared back to UTC');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
