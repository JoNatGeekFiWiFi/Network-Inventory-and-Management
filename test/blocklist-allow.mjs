// Allowlist: our own addresses must be subtracted from the blocklist before it is pushed.
import { normaliseAllow, isAllowed, filterBlocklist } from '../lib/blocklist-allow.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };

// --- normalise ---
ok(JSON.stringify(normaliseAllow(['5.78.231.2', ' 203.0.113.0/24 ', '', null, 'nonsense', '5.78.231.2']))
   === JSON.stringify(['5.78.231.2', '203.0.113.0/24']),
   'normalise trims, drops blanks/garbage, dedupes, keeps order');
ok(normaliseAllow(['10.0.0.0/33']).length === 0, 'rejects an impossible prefix length');

// --- isAllowed ---
ok(isAllowed('5.78.231.2', ['5.78.231.2']), 'exact address is allowed');
ok(isAllowed('203.0.113.77', ['203.0.113.0/24']), 'address inside an allowed range is allowed');
ok(!isAllowed('203.0.114.1', ['203.0.113.0/24']), 'address just outside the range is not allowed');
ok(!isAllowed('5.78.231.2', []), 'nothing is allowed when the list is empty');

// --- filterBlocklist ---
{
  const want = ['198.51.100.9', '5.78.231.2', '203.0.113.50', '203.0.113.51', '192.0.2.7'];
  const { ips, held } = filterBlocklist(want, ['5.78.231.2', '203.0.113.0/24']);
  ok(JSON.stringify(ips) === JSON.stringify(['198.51.100.9', '192.0.2.7']), 'our addresses are removed from the pushed set');
  ok(held.length === 3, 'three addresses were held back');
  ok(held.find(h => h.ip === '5.78.231.2').by === '5.78.231.2', 'held entry records the exact match that protected it');
  ok(held.find(h => h.ip === '203.0.113.50').by === '203.0.113.0/24', 'held entry records the range that protected it');
}
{
  // The decisive case: a hand-pasted range that covers our server. The old per-router exact-match
  // check would never have caught this, because it only ever compares bare addresses.
  const { ips, held } = filterBlocklist(['5.78.231.2'], ['5.78.231.0/24']);
  ok(ips.length === 0 && held.length === 1, 'a range covering our server is held, not pushed');
}
{
  const { ips, held } = filterBlocklist(['198.51.100.9'], []);
  ok(ips.length === 1 && held.length === 0, 'empty allowlist passes everything through unchanged');
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
