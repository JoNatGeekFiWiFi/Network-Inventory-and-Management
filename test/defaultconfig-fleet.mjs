// Fleet-derived LAN defaults: capture from hardware, then choose a value with a precedence that
// cannot silently move a site onto someone else's subnet.

import {
  isPrivateV4, normaliseLanAddress, extractLanAddress, normaliseDns, mostCommon,
  fleetDefaults, resolveForDevice, FALLBACK_LAN, FALLBACK_DNS
} from '../lib/defaultconfig/fleet.js';

let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

// ---- private address detection ---------------------------------------------------------------
{
  ok(isPrivateV4('192.168.1.1'), '192.168.x is private');
  ok(isPrivateV4('10.20.1.1'), '10.x is private');
  ok(isPrivateV4('172.16.0.1'), '172.16 is private');
  ok(isPrivateV4('172.31.255.1'), '172.31 is private');
  ok(!isPrivateV4('172.32.0.1'), '172.32 is NOT private (the range ends at 31)');
  ok(!isPrivateV4('8.8.8.8'), 'a public address is not private');
  ok(!isPrivateV4('not-an-ip'), 'garbage is not private');
}

// ---- address normalisation -------------------------------------------------------------------
{
  ok(normaliseLanAddress('192.168.88.1/24') === '192.168.88.1/24', 'a valid CIDR passes through');
  ok(normaliseLanAddress('192.168.88.1-24') === '192.168.88.1/24', 'a hyphen typo is accepted as a prefix');
  ok(normaliseLanAddress('192.168.88.1') === null, 'a bare address is rejected (a prefix is required)');
  ok(normaliseLanAddress('') === null, 'empty is rejected');
  ok(normaliseLanAddress('192.168.88.1/33') === null, 'an impossible prefix is rejected');
}

// ---- DNS normalisation -----------------------------------------------------------------------
{
  ok(normaliseDns('1.1.1.1, 8.8.8.8') === '1.1.1.1,8.8.8.8', 'spaces are normalised away');
  ok(normaliseDns('1.1.1.1 8.8.8.8') === '1.1.1.1,8.8.8.8', 'spaces work as separators');
  ok(normaliseDns('1.1.1.1,1.1.1.1') === '1.1.1.1', 'duplicates collapse');
  ok(normaliseDns('1.1.1.1,not-an-ip') === null, 'a partly-bad list is rejected rather than half-used');
  ok(normaliseDns('') === null, 'empty is rejected');
  ok(normaliseDns('1.1.1.1,8.8.8.8,9.9.9.9,8.8.4.4').split(',').length === 3, 'the list is capped at three servers');
}

// ---- picking the LAN address out of a router's own listing ------------------------------------
{
  const addresses = [
    { address: '203.0.113.5/24', interface: 'ether1' },          // public WAN
    { address: '192.168.88.1/24', interface: 'bridge-lan' },     // the LAN bridge
    { address: '10.30.4.10/24', interface: 'wg-mgmt' },          // our management overlay
    { address: '169.254.1.1/16', interface: 'ether4' }           // link-local noise
  ];
  const lan = extractLanAddress(addresses, { mgmtAddress: '10.30.4.10' });
  ok(lan === '192.168.88.1/24', 'the LAN bridge wins over WAN, overlay and link-local');

  // Our own management address must never be chosen as the LAN, or a site ends up colliding with
  // the overlay subnet.
  const onlyMgmt = extractLanAddress([{ address: '10.30.4.10/24', interface: 'bridge' }], { mgmtAddress: '10.30.4.10' });
  ok(onlyMgmt === null, 'the management address is never picked as the LAN');

  // A bare port is a worse LAN than a bridge.
  const both = extractLanAddress([
    { address: '192.168.1.1/24', interface: 'ether2' },
    { address: '10.0.0.1/24', interface: 'bridge0' }
  ], {});
  ok(both === '10.0.0.1/24', 'a bridge is preferred to a bare port');

  ok(extractLanAddress([], {}) === null, 'nothing in, nothing out');
  ok(extractLanAddress(null, {}) === null, 'null is tolerated');
}

// ---- most common, and refusing to suggest a collision --------------------------------------
{
  ok(mostCommon(['a', 'a', 'b']).value === 'a', 'a clear majority is suggested');
  ok(mostCommon(['a', 'a', 'b']).count === 2, 'the count is reported');
  ok(mostCommon(['a', 'a', 'b']).usable === true, 'a majority is marked usable');

  // The case that matters: two sites on different subnets, one vote each. Suggesting either one
  // would put a new unit on a collision course with that customer.
  const tie = mostCommon(['10.17.17.1/24', '10.148.38.1/24']);
  ok(tie.value === null, 'a tie yields no suggestion at all');
  ok(tie.usable === false, 'and is marked unusable');
  ok(tie.total === 2, 'the tie still reports what it saw');

  const single = mostCommon(['10.17.17.1/24']);
  ok(single.value === null, 'one device agreeing is not a majority — no suggestion');
  ok(single.count === 1, 'the single observation is reported');

  ok(mostCommon(['a', 'a', 'a', 'b']).value === 'a', 'three of four is a majority');
  ok(mostCommon([]).value === null, 'no values, no suggestion');
  ok(mostCommon([null, '', undefined]).value === null, 'blank values are ignored');
}

// ---- fleet defaults --------------------------------------------------------------------------
{
  const devices = [
    { lan_address: '192.168.88.1/24', dns_servers: '1.1.1.1,8.8.8.8' },
    { lan_address: '192.168.88.1/24', dns_servers: '1.1.1.1,8.8.8.8' },
    { lan_address: '10.20.1.1/24', dns_servers: '8.8.8.8' },
    { lan_address: null, dns_servers: null }
  ];
  const f = fleetDefaults(devices);
  ok(f.lanAddress.value === '192.168.88.1/24', 'the fleet suggestion is the most common LAN');
  ok(f.lanAddress.count === 2 && f.lanAddress.total === 3, 'how many devices agree is reported');
  ok(f.dnsServers.value === '1.1.1.1,8.8.8.8', 'the DNS suggestion is the most common list');
}

// ---- precedence ------------------------------------------------------------------------------
{
  const fleet = { lanAddress: { value: '192.168.88.1/24', count: 3 }, dnsServers: { value: '1.1.1.1', count: 2 } };

  // The device's own record beats everything: a unit that was on 10.20.1.0/24 comes back there.
  const own = resolveForDevice({ lan_address: '10.20.1.1/24' }, { lanAddress: '10.99.0.1/24' }, fleet);
  ok(own.lanAddress === '10.20.1.1/24', 'the device\'s own last-known LAN wins');
  ok(own.lanSource === 'device', 'and the source says so');

  // A manual setting beats the fleet, for a unit with no history.
  const man = resolveForDevice({}, { lanAddress: '10.99.0.1/24' }, fleet);
  ok(man.lanAddress === '10.99.0.1/24', 'a manual setting beats the fleet suggestion');
  ok(man.lanSource === 'manual', 'and the source says so');

  // Fleet when there is neither.
  const fl = resolveForDevice({}, {}, fleet);
  ok(fl.lanAddress === '192.168.88.1/24', 'the fleet suggestion is used when nothing else exists');
  ok(fl.lanSource === 'fleet', 'and the source says so');

  // Fallback when the fleet has nothing.
  const fb = resolveForDevice({}, {}, { lanAddress: { value: null }, dnsServers: { value: null } });
  ok(fb.lanAddress === FALLBACK_LAN, 'the documented fallback is last');
  ok(fb.lanSource === 'fallback', 'and it is labelled as a fallback, not as knowledge');
  ok(fb.dnsServers === FALLBACK_DNS, 'the DNS fallback is used too');

  // Garbage in a manual field must not break generation.
  const bad = resolveForDevice({}, { lanAddress: 'nonsense' }, fleet);
  ok(bad.lanAddress === '192.168.88.1/24', 'an invalid manual value falls through instead of producing a bad config');

  // An invalid device record must not win either.
  const badOwn = resolveForDevice({ lan_address: 'garbage' }, { lanAddress: '10.99.0.1/24' }, fleet);
  ok(badOwn.lanAddress === '10.99.0.1/24', 'an invalid device value falls through to the manual one');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
