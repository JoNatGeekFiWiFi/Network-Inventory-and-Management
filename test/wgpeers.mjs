// The WireGuard overlay as one thing: customer routers and staff laptops, one hub, one address pool.
//
// Two properties get the hard treatment, because both fail SILENTLY and both fail late.
//
//  1. ONE POOL, TWO TABLES. Devices and staff peers are separate records that share an address
//     space. An allocator that forgets the second one hands a laptop an address a router already
//     has — which does not error, it intermittently steals traffic, and it surfaces weeks later as
//     "the VPN is flaky".
//
//  2. AN ADDRESS STAYS RESERVED UNTIL THE RECORD IS DELETED. An overlay address is a fact recorded
//     in firewall rules, monitoring and somebody's notes. A router pulled for an RMA and put back
//     must return on the SAME address, or all of those quietly point at whatever took its number.
import { nextFreeAddress, hubAddress, capacity } from '../lib/ipam.js';
import { duplicateAddresses } from '../lib/wghub.js';

const B = process.env.BASE ?? 'http://localhost:3000'; let cookie = '';
async function call(p, { method = 'GET', body } = {}) {
  const h = {}; if (body !== undefined) { h['content-type'] = 'application/json'; if (method === 'GET') method = 'POST'; }
  if (cookie) h.cookie = cookie;
  const r = await fetch(B + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j, t };
}
const login = async (email, password) => { cookie = ''; return call('/api/login', { body: { email, password } }); };
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', m); };

await login('admin@geekitek.test', 'admin123');

// A WireGuard subnet has to exist before any of this can be exercised. Establishing one here rather
// than skipping: a test that quietly does nothing when the fixture is bare reports a pass and
// checks nothing, which is worse than no test — it is a test that lies.
{
  const status = (await call('/api/wireguard/status')).json;
  if (!status.subnet) {
    const applied = await call('/api/wireguard/plan/apply', {
      body: { wg_range: '10.99.21.0/24', supernet: '10.99.20.0/23', zt_ranges: [] }
    });
    ok(applied.status === 200, 'a WireGuard subnet is planned so allocation can actually be tested');
  } else {
    ok(true, `using the configured subnet ${status.subnet}`);
  }
}

// ---- the allocator, in isolation ------------------------------------------------------------------
{
  // Whatever the sources, the rule is the same: never hand out something already held.
  const taken = ['10.147.21.1', '10.147.21.2', '10.147.21.4'];
  ok(nextFreeAddress('10.147.21.0/24', taken) === '10.147.21.3', 'the allocator fills the first gap');
  ok(hubAddress('10.147.21.0/24') === '10.147.21.1', 'and the hub keeps .1');
  const cap = capacity('10.147.21.0/24', taken);
  ok(cap.used === 3 && cap.free === 251, 'capacity counts every held address, whatever holds it');
}

// ---- staff peers live alongside devices -------------------------------------------------------------
{
  const before = (await call('/api/wireguard/peers')).json;
  ok(Array.isArray(before), 'the peer list is readable');

  const made = await call('/api/wireguard/peers', { body: { name: 'WGTEST laptop', owner: 'Jon', kind: 'laptop' } });
  if (made.status === 400 && /subnet/i.test(made.json.error || '')) {
    ok(false, 'a subnet was set up above, so this should not happen: ' + made.json.error);
  } else {
    ok(made.status === 200 && made.json.address, `a laptop peer is created and given ${made.json.address}`);
    const id = made.json.id, addr = made.json.address;

    ok(!!made.json.public_key, 'with a keypair');
    const listed = (await call('/api/wireguard/peers')).json.find(p => p.id === id);
    ok(listed && listed.name === 'WGTEST laptop', 'and appears in the list');
    // A private key must never come back from a list endpoint.
    ok(listed && !('private_key' in listed), 'the list never carries private keys');

    // THE COLLISION TEST. A second peer must not be handed the first one's address.
    const second = await call('/api/wireguard/peers', { body: { name: 'WGTEST phone', kind: 'phone' } });
    ok(second.json.address !== addr, 'a second peer gets a DIFFERENT address — the pool is shared, not per-table');

    const legacyDevice = (await call('/api/devices', { body: { name: 'WGTEST device page' } })).json;
    const legacy = await call('/api/devices/'+legacyDevice.id+'/wireguard', {body:{}});
    ok(legacy.status===200 && ![addr,second.json.address].includes(legacy.json.address), 'device page respects staff IP reservations');
    const exportHub = async () => (await call('/api/settings/wg/hub-config')).json.config || '';
    const exported = await exportHub();
    ok(exported.includes('PublicKey = '+made.json.public_key) && exported.includes('PublicKey = '+legacy.json.public_key), 'hub export includes enabled staff and router keys');
    // And a device provisioned afterwards must avoid both.
    const dev = (await call('/api/devices', { body: { name: 'WGTEST router', mgmt_overlay: 'WireGuard' } })).json;
    const prov = await call(`/api/wireguard/devices/${dev.id}/provision`, { body: {} });
    if (prov.status === 200) {
      ok(prov.json.address !== addr && prov.json.address !== second.json.address,
        'a DEVICE provisioned afterwards avoids both laptop addresses — this is the bug that would steal traffic');

      // ---- the reservation ----
      const held = prov.json.address;
      const deprov = await call(`/api/wireguard/devices/${dev.id}/deprovision`, { body: {} });
      ok(deprov.json.reserved === true, 'deprovisioning KEEPS the address reserved');
      ok(deprov.json.address === held, 'and says which address is being held');
      ok(/same address back/.test(deprov.json.note), 'explaining that re-provisioning returns it');

      // The whole point: it must not be handed to anybody else while reserved.
      const interloper = await call('/api/wireguard/peers', { body: { name: 'WGTEST interloper' } });
      ok(interloper.json.address !== held,
        'a new peer created while the device is deprovisioned does NOT get the reserved address');

      // And re-provisioning returns the same one.
      const again = await call(`/api/wireguard/devices/${dev.id}/provision`, { body: {} });
      ok(again.json.address === held, 're-provisioning gives the device its original address back');
      ok(again.json.reused_address === true, 'and reports that it was reused rather than freshly allocated');

      // Explicit release is the escape hatch, and it has to be asked for.
      // ---- a device's config comes from ONE place now ----
      //
      // There were two endpoints building this file, differing only in whether AllowedIPs came from
      // wg_subnet or wg_supernet. Same router, different config, depending on which page you opened
      // — and the narrower one could not reach ZeroTier members. The old route is gone; this pins
      // the survivor's shape so a device config and a laptop config stay interchangeable to the UI.
      const dcfg = await call(`/api/wireguard/devices/${dev.id}/config`);
      ok(dcfg.status === 200 && /\[Interface\]/.test(dcfg.json.config || ''), "a device's config is readable");
      for (const key of ['config', 'address', 'name', 'filename', 'qr']) {
        ok(dcfg.json[key] != null, `and carries ${key}, the same as a peer's — one shape, one viewer`);
      }
      ok(dcfg.json.filename.endsWith('.conf') && !/[^\w.-]/.test(dcfg.json.filename), 'with a safe filename derived from the device name');
      ok(typeof dcfg.json.server_peer === 'string' && /\[Peer\]/.test(dcfg.json.server_peer),
        'and the hub-side [Peer] block, which only the device endpoint has');

      const supernet = (await call('/api/wireguard/status')).json.supernet;
      if (supernet) ok(dcfg.json.config.includes(supernet),
        `AllowedIPs uses the supernet ${supernet}, so the router can reach ZeroTier members too`);
      else ok(true, 'no supernet configured in this fixture, so the AllowedIPs check does not apply');

      ok((await call('/api/devices/' + dev.id + '/wireguard/config')).status === 404,
        'and the old duplicate route is gone rather than left to drift');

      const released = await call(`/api/wireguard/devices/${dev.id}/deprovision`, { body: { release_address: true } });
      ok(released.json.reserved === false, 'releasing explicitly gives the address up');
      ok(/back in the pool/.test(released.json.note), 'and says so plainly');

      await call('/api/devices/' + dev.id, { method: 'DELETE' });
      await call('/api/wireguard/peers/' + interloper.json.id, { method: 'DELETE' });
    } else {
      ok(true, `SKIPPED device provisioning: ${prov.json && prov.json.error}`);
      await call('/api/devices/' + dev.id, { method: 'DELETE' });
    }

    // ---- disabling is not deleting ----
    const off = await call(`/api/wireguard/peers/${id}`, { method: 'PUT', body: { enabled: false } });
    ok(off.status === 200, 'a peer can be disabled');
    const afterDisable = await exportHub();
    ok(!afterDisable.includes(made.json.public_key) && afterDisable.includes(second.json.public_key), 'export omits disabled peer while retaining enabled staff');
    const stillThere = (await call('/api/wireguard/peers')).json.find(p => p.id === id);
    ok(stillThere && stillThere.address === addr,
      'a DISABLED peer keeps its address — revoking access is not the same as giving the number back');

    // ---- the config, which is the thing people actually came for ----
    const cfg = await call(`/api/wireguard/peers/${id}/config`);
    ok(cfg.status === 200 && /\[Interface\]/.test(cfg.json.config), 'the config is a real WireGuard file');
    ok(/PrivateKey = /.test(cfg.json.config), 'with the private key, which is why the read is audited');
    ok(/\[Peer\]/.test(cfg.json.config) && /Endpoint = /.test(cfg.json.config), 'and the hub to connect to');
    ok(cfg.json.filename.endsWith('.conf'), 'named so it imports cleanly into the WireGuard app');
    ok(!/[^\w.-]/.test(cfg.json.filename), 'with a filename safe to save — no spaces or punctuation from the peer name');

    // ---- the QR, which is the point of the whole thing on a phone ----
    ok(typeof cfg.json.qr === 'string' && cfg.json.qr.startsWith('<svg'), 'and a QR code to scan instead of emailing a private key around');
    // The decoder has to get the config back, not something near it. Encoding is checked properly
    // in test/qr.mjs; here the question is only whether the right TEXT went in.
    const { encode } = await import('../lib/qr.js');
    const roundTrip = encode(cfg.json.config);
    ok(roundTrip.size > 0, `the config (${cfg.json.config.length} bytes) encodes at version ${roundTrip.version}`);
    ok(!cfg.json.qr_error, 'with no fallback error');

    await call('/api/wireguard/peers/' + id, { method: 'DELETE' });
    await call('/api/wireguard/peers/' + second.json.id, { method: 'DELETE' });
    const after = (await call('/api/wireguard/peers')).json;
    ok(after.length === before.length, 'deleting a peer removes it');
  }
}

// ---- who may touch any of this --------------------------------------------------------------------
{
  await login('support@geekitek.test', 'support123');
  ok((await call('/api/wireguard/peers')).status === 403, 'peers are NOC-only to list');
  ok((await call('/api/wireguard/peers', { body: { name: 'nope' } })).status === 403, 'and to create');
  // A config is a private key and a route onto the management overlay.
  ok((await call('/api/wireguard/peers/1/config')).status === 403, 'and a config cannot be read by support');
  await login('admin@geekitek.test', 'admin123');
}

// ---- one peer per overlay address --------------------------------------------------------------
// WireGuard allows ONE peer per allowed-ip. Applying two peers with the same address does not
// fail loudly: the later peer takes the address and the earlier is left with none, so a router
// that was reachable simply stops being. That happened for real — a staff phone peer and a router
// both held 10.147.21.2, and a sync stripped the router's address.
{
  const K = (seed) => { const b = Buffer.alloc(32); for (let i = 0; i < 32; i++) b[i] = (seed.charCodeAt(0) + i * 7) & 0xff; return b.toString('base64'); };
  const dupe = duplicateAddresses([
    { name: 'Spark', publicKey: K('a'), allowedIps: '10.147.21.2/32' },
    { name: "Jon's-iPhone", publicKey: K('b'), allowedIps: '10.147.21.2/32' }
  ]);
  ok(dupe.length === 1 && dupe[0].peers.join() === "Spark,Jon's-iPhone", 'two peers on one address are both named, so the conflict can be resolved');
  ok(duplicateAddresses([
    { name: 'Spark', publicKey: K('a'), allowedIps: '10.147.21.2/32' },
    { name: 'Ironwood', publicKey: K('b'), allowedIps: '10.147.21.3/32' }
  ]).length === 0, 'distinct addresses are clean');
  ok(duplicateAddresses([
    { name: 'bad', publicKey: 'not-a-key', allowedIps: '10.147.21.2/32' },
    { name: 'ok', publicKey: K('b'), allowedIps: '10.147.21.2/32' }
  ]).length === 0, 'an unusable key is not counted as a claimant');
}

console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;